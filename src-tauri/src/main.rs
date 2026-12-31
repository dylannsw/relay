// Hide the console window in release builds on Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod agent;
mod bookmark_handoff;
mod bookmarks;
mod browser;
mod calendar;
mod calendar_edit;
mod clipboard;
mod colors;
mod commands;
mod config;
mod crypt;
mod db;
mod default_browser;
mod dictation;
mod error;
mod feeds;
mod frames;
mod frost;
mod gcal;
mod gmail;
mod history;
mod http;
mod ics;
mod menu_layer;
mod mime;
mod models;
mod notifications;
mod oauth;
mod places;
mod senders;
mod state;
mod sync;
mod tasks;
mod telegram;
mod watch;

use std::sync::Arc;

use tauri::Manager;

fn main() {
    let builder = tauri::Builder::default();
    // One Relay at a time: opening it again brings the running window forward instead. Must be
    // the first plugin. Left out of dev builds, which share the identifier and would otherwise
    // just focus the installed Relay.
    #[cfg(any(not(debug_assertions), all(windows, not(dev))))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
        default_browser::receive(app, args);
        notifications::bring_forward(app);
    }));
    #[cfg(windows)]
    let builder = builder.plugin(tauri_plugin_deep_link::init());
    builder
        .manage(bookmark_handoff::PendingHandoffs::default())
        .manage(default_browser::PendingLinks::default())
        .register_asynchronous_uri_scheme_protocol(bookmarks::MEDIA_SCHEME, bookmarks::respond)
        // The Code page's previews and visuals, in an origin of their own (see frames.rs).
        .register_uri_scheme_protocol(frames::SCHEME, frames::respond)
        .plugin(tauri_plugin_opener::init())
        // Self-updates: checks the endpoint in tauri.conf.json, verifies the signature, installs.
        .plugin(tauri_plugin_updater::Builder::new().build())
        // Lets the UI restart Relay after an update is installed.
        .plugin(tauri_plugin_process::init())
        // Folder and picture pickers (the vault folder, the Home banner).
        .plugin(tauri_plugin_dialog::init())
        // Opens where you left it: the window's size, position and maximized state are saved on
        // close and restored at launch (tauri.conf.json's size is only for the very first run).
        // Not the rest of what the plugin can restore: decorations and visibility are Relay's to set.
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::SIZE
                        | tauri_plugin_window_state::StateFlags::POSITION
                        | tauri_plugin_window_state::StateFlags::MAXIMIZED,
                )
                .build(),
        )
        // A reload of Relay's interface (Vite's full reload, a stray reload key) would leave the browser's
        // native pages behind, over a new interface that knows nothing of them: it starts with none.
        .on_page_load(|webview, payload| {
            if webview.label() == "main" && matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                browser::interface_loading(webview.app_handle());
            }
        })
        .setup(|app| {
            frost::start(app.handle());
            notifications::clear_all();
            #[cfg(windows)]
            bookmark_handoff::register(app.handle())?;
            default_browser::receive(app.handle(), std::env::args());
            let state = Arc::new(state::AppState::init(app.handle())?);
            app.manage(state.clone());
            sync::spawn_background(app.handle().clone(), state.clone());
            // Telegram reconnects with its saved session (if you've signed in) in the background.
            let tg = Arc::new(telegram::Telegram::new(state.data_dir()));
            app.manage(tg.clone());
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move { tg.autostart(&handle).await });
            // Code page: Claude, Codex and Gemini sessions. Their processes start when a session is used.
            let agent = Arc::new(agent::Agent::for_app(app.handle().clone(), state.data_dir())?);
            agent.watch();
            app.manage(agent);
            tasks::spawn_watcher(app.handle().clone(), state.clone());
            bookmarks::spawn_watcher(app.handle().clone(), state);
            history::prune_on_start(app.handle());
            browser::spawn_sleeper(app.handle().clone());
            browser::spawn_blank(app.handle().clone());
            browser::spawn_scroll_watch(app.handle().clone());
            browser::spawn_near_strip_watch(app.handle().clone());
            if let Some(window) = app.get_webview_window("main") {
                let handle = app.handle().clone();
                window.on_window_event(move |e| match e {
                    tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_) => browser::window_moved(&handle),
                    tauri::WindowEvent::CloseRequested { api, .. } if browser::close_after_fullscreen(&handle) => api.prevent_close(),
                    _ => {}
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            bookmark_handoff::take_bookmark_handoffs,
            default_browser::take_web_links,
            default_browser::default_browser,
            default_browser::open_default_browser_settings,
            browser::browser_clear,
            bookmarks::capture::bookmark_image_preview,
            browser::browser_decide,
            browser::browser_open,
            browser::browser_navigate,
            browser::browser_command,
            browser::browser_activate,
            browser::browser_wake,
            browser::browser_close,
            browser::browser_layout,
            browser::browser_notch,
            browser::browser_zoom,
            browser::browser_find,
            browser::browser_find_step,
            browser::browser_find_close,
            browser::browser_set_sleep,
            browser::browser_unload,
            browser::browser_shortcuts,
            browser::browser_menu_choose,
            browser::browser_row_menu,
            menu_layer::browser_layer_show,
            menu_layer::browser_layer_frames,
            menu_layer::browser_layer_closed,
            menu_layer::browser_layer_focus,
            browser::browser_site_info,
            browser::browser_site_certificate,
            browser::browser_set_site_permission,
            browser::browser_reset_site_permissions,
            browser::browser_clear_site_cookies,
            browser::browser_forget_site,
            browser::browser_set_tracking_prevention,
            browser::browser_set_youtube_theater,
            browser::browser_cover,
            browser::browser_menu_shown,
            menu_layer::browser_layer_ready,
            menu_layer::browser_hover_card_event,
            menu_layer::browser_toast_event,
            browser::browser_top_color,
            browser::browser_still,
            browser::browser_live,
            browser::browser_live_stop,
            browser::browser_watch_scroll,
            browser::media::browser_media,
            browser::media::browser_media_action,
            frost::set_window_frost,
            notifications::notification_show,
            notifications::notification_clear,
            dictation::dictation_start,
            dictation::dictation_stop,
            commands::get_config,
            commands::save_config,
            commands::save_display_name,
            commands::list_accounts,
            commands::add_account,
            commands::grant_calendar_access,
            commands::cancel_sign_in,
            commands::remove_account,
            commands::update_account,
            commands::list_messages,
            commands::count_messages,
            commands::list_sender_groups,
            commands::get_message,
            commands::download_attachment,
            commands::save_to_downloads,
            commands::set_read,
            commands::set_starred,
            commands::move_message,
            commands::move_messages,
            commands::send_message,
            commands::file_info,
            commands::list_drafts,
            commands::save_draft,
            commands::delete_draft,
            commands::sync_now,
            commands::save_tasks_config,
            commands::save_obsidian_vault,
            commands::save_bookmarks_config,
            browser::downloads::download_list,
            browser::downloads::download_action,
            browser::downloads::download_clear,
            history::history_suggest,
            history::history_autofill,
            history::history_list,
            history::history_top,
            history::history_forget,
            history::history_forget_site,
            history::history_clear,
            history::history_count,
            history::save_history_config,
            commands::bookmarks_load,
            commands::bookmarks_open_folder,
            commands::bookmarks_write_boards,
            commands::bookmarks_write_note,
            commands::bookmarks_create,
            commands::bookmarks_capture,
            commands::bookmarks_recover_note,
            commands::bookmark_reveal_note,
            commands::bookmark_reveal_media,
            commands::bookmark_sample_image,
            commands::bookmarks_export,
            commands::tasks_load,
            commands::tasks_write,
            commands::set_task_banner,
            commands::read_image,
            commands::list_calendars,
            commands::list_calendar_events,
            commands::save_calendar_config,
            commands::sync_calendars,
            commands::create_calendar_event,
            commands::update_calendar_event,
            commands::delete_calendar_event,
            commands::rsvp_calendar_event,
            commands::calendar_event_series,
            commands::search_places,
            commands::add_calendar_feed,
            commands::update_calendar_feed,
            commands::remove_calendar_feed,
            telegram::telegram_status,
            telegram::telegram_set_keys,
            telegram::telegram_send_code,
            telegram::telegram_sign_in,
            telegram::telegram_check_password,
            telegram::telegram_restart_login,
            telegram::telegram_reconnect,
            telegram::telegram_sign_out,
            telegram::telegram_chats,
            telegram::telegram_messages,
            telegram::telegram_topics,
            telegram::telegram_send,
            telegram::telegram_members,
            telegram::telegram_mark_read,
            telegram::telegram_set_online,
            telegram::telegram_react,
            telegram::telegram_reactors,
            telegram::telegram_forward,
            telegram::telegram_edit,
            telegram::telegram_delete_messages,
            telegram::telegram_archive,
            telegram::telegram_delete_chat,
            telegram::telegram_chat_photo,
            telegram::telegram_photo,
            telegram::telegram_sticker,
            telegram::telegram_media_file,
            telegram::telegram_thumb,
            telegram::telegram_save_media,
            telegram::telegram_send_file,
            clipboard::clipboard_file_paths,
            clipboard::clipboard_write_text,
            clipboard::stage_pasted_file,
            telegram::telegram_send_voice,
            telegram::stickers::telegram_sticker_sets,
            telegram::stickers::telegram_sticker_file,
            telegram::stickers::telegram_send_sticker,
            agent::agent_cli_status,
            agent::agent_cli_latest,
            agent::agent_cli_update,
            agent::agent_projects,
            agent::agent_add_project,
            agent::agent_remove_project,
            agent::agent_sessions,
            agent::agent_new_session,
            agent::agent_warm,
            agent::agent_warm_new,
            agent::agent_set_provider,
            agent::agent_claude_models,
            agent::agent_codex_models,
            agent::agent_gemini_models,
            agent::agent_connections,
            agent::agent_session_context,
            agent::agent_items,
            agent::agent_deleted_elsewhere,
            agent::agent_send,
            agent::agent_stop,
            agent::agent_answer,
            agent::agent_set_mode,
            agent::agent_bypass_allowed,
            agent::agent_set_bypass_allowed,
            agent::agent_rename_session,
            agent::agent_delete_session,
            agent::agent_rewind,
            agent::agent_archived_sessions,
            agent::agent_restore_session,
            agent::agent_importable,
            agent::agent_import,
            agent::git::agent_git_diff,
            agent::git::agent_read_file,
            agent::git::agent_open_folder,
        ])
        .build(tauri::generate_context!())
        .expect("error while running Relay")
        .run(|app, event| {
            // The agents' processes don't outlive Relay.
            if let tauri::RunEvent::Exit = event {
                if let Some(agent) = app.try_state::<Arc<agent::Agent>>() {
                    agent.shutdown();
                }
                notifications::clear_all();
            }
        });
}

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Mutex, RwLock};
use std::time::Duration;

use rusqlite::Connection;
use tauri::{AppHandle, Manager};
use tokio::sync::oneshot;

use crate::bookmarks::BookmarksConfigPatch;
use crate::config::{CalendarConfig, Config, TasksConfig};
use crate::error::{msg, Error, Result};
use crate::models::Account;
use crate::{crypt, db, oauth};

struct CachedToken {
    access_token: String,
    expires_at: i64,
}

pub struct AppState {
    db: Mutex<Connection>,
    pub http: reqwest::Client,
    config: RwLock<Config>,
    config_path: PathBuf,
    data_dir: PathBuf,
    documents_dir: PathBuf,
    tokens: Mutex<HashMap<String, CachedToken>>,
    refresh_lock: tokio::sync::Mutex<()>,
    pub sync_lock: tokio::sync::Mutex<()>,
    pub calendar_lock: tokio::sync::Mutex<()>,
    pub bookmark_writes: Mutex<()>,
    /// Whether bookmarks left in the Obsidian vault have been looked for (bookmarks/relocate.rs).
    pub bookmarks_settled: Mutex<bool>,
    pub bookmark_captures: crate::bookmarks::capture::Reservations,
    pub auth_cancel: Mutex<Option<oneshot::Sender<()>>>,
}

fn now_secs() -> i64 {
    chrono::Utc::now().timestamp()
}

impl AppState {
    pub fn init(app: &AppHandle) -> Result<Self> {
        let data_dir = app.path().app_data_dir().map_err(|e| msg(e.to_string()))?;
        let config_dir = app.path().app_config_dir().map_err(|e| msg(e.to_string()))?;
        let documents_dir = app.path().document_dir().map_err(|e| msg(e.to_string()))?;
        Self::init_in(data_dir, config_dir, documents_dir)
    }

    pub(crate) fn init_in(data_dir: PathBuf, config_dir: PathBuf, documents_dir: PathBuf) -> Result<Self> {
        std::fs::create_dir_all(&data_dir)?;
        std::fs::create_dir_all(&config_dir)?;

        let conn = db::open(&data_dir.join("relay.db"))?;
        // WebView2 operations cannot be reattached after a restart.
        conn.execute("UPDATE browser_downloads SET status='failed' WHERE status IN ('active','paused')", [])?;
        let config_path = config_dir.join("config.json");
        let config = Config::load(&config_path);
        let http = reqwest::Client::builder()
            .user_agent(concat!("Relay/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(90))
            .build()?;

        Ok(Self {
            db: Mutex::new(conn),
            http,
            config: RwLock::new(config),
            config_path,
            data_dir,
            documents_dir,
            tokens: Mutex::new(HashMap::new()),
            refresh_lock: tokio::sync::Mutex::new(()),
            sync_lock: tokio::sync::Mutex::new(()),
            calendar_lock: tokio::sync::Mutex::new(()),
            bookmark_writes: Mutex::new(()),
            bookmarks_settled: Mutex::new(false),
            bookmark_captures: Default::default(),
            auth_cancel: Mutex::new(None),
        })
    }

    /// Runs a closure against the database. Keep these short: never await inside.
    pub fn db<T>(&self, f: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
        let conn = self.db.lock().map_err(|_| msg("Database lock poisoned"))?;
        f(&conn)
    }

    pub fn config(&self) -> Config {
        self.config.read().expect("config lock").clone()
    }

    /// Saves the mail settings and shortcuts, preserving settings owned by other commands.
    pub fn save_config(&self, cfg: Config) -> Result<Config> {
        self.update_config(|current| {
            let mut cfg = cfg;
            cfg.tasks = std::mem::take(&mut current.tasks);
            cfg.bookmarks = std::mem::take(&mut current.bookmarks);
            cfg.display_name = std::mem::take(&mut current.display_name);
            cfg.calendar = std::mem::take(&mut current.calendar);
            cfg.history = current.history.clone();
            *current = cfg;
        })
    }

    pub fn save_tasks_config(&self, tasks: TasksConfig) -> Result<Config> {
        self.update_config(|cfg| {
            let vault_path = std::mem::take(&mut cfg.tasks.vault_path);
            cfg.tasks = tasks;
            cfg.tasks.vault_path = vault_path;
        })
    }

    pub fn save_obsidian_vault(&self, vault_path: String) -> Result<Config> {
        let cfg = self.update_config(|cfg| cfg.tasks.vault_path = vault_path)?;
        // It may hold bookmarks from before they moved to Documents.
        *self.bookmarks_settled.lock().map_err(|_| msg("Bookmark folder lock poisoned"))? = false;
        Ok(cfg)
    }

    pub fn save_bookmarks_config(&self, patch: BookmarksConfigPatch) -> Result<Config> {
        self.update_config(|cfg| patch.apply(&mut cfg.bookmarks))
    }

    pub fn save_calendar_config(&self, calendar: CalendarConfig) -> Result<Config> {
        self.update_config(|cfg| cfg.calendar = calendar)
    }

    pub fn save_history_config(&self, history: crate::history::HistoryConfig) -> Result<Config> {
        self.update_config(|cfg| cfg.history = history)
    }

    pub fn save_display_name(&self, name: String) -> Result<Config> {
        self.update_config(|cfg| cfg.display_name = name)
    }

    /// Changes a copy of the settings, tidies it, saves it to disk, then makes it current.
    /// Nothing changes if saving fails.
    fn update_config(&self, change: impl FnOnce(&mut Config)) -> Result<Config> {
        let mut current = self.config.write().expect("config lock");
        let mut cfg = current.clone();
        change(&mut cfg);
        let cfg = cfg.normalized();
        cfg.save(&self.config_path)?;
        *current = cfg.clone();
        Ok(cfg)
    }

    pub fn data_dir(&self) -> &std::path::Path {
        &self.data_dir
    }

    /// The user's Documents folder, which holds Relay\Bookmarks.
    pub fn documents_dir(&self) -> &std::path::Path {
        &self.documents_dir
    }

    fn cached_token(&self, account_id: &str) -> Option<String> {
        let tokens = self.tokens.lock().ok()?;
        tokens
            .get(account_id)
            .filter(|t| t.expires_at - 60 > now_secs())
            .map(|t| t.access_token.clone())
    }

    pub fn cache_token(&self, account_id: &str, access_token: String, expires_in: i64) {
        if let Ok(mut t) = self.tokens.lock() {
            t.insert(
                account_id.to_string(),
                CachedToken {
                    access_token,
                    expires_at: now_secs() + expires_in,
                },
            );
        }
    }

    pub fn invalidate_token(&self, account_id: &str) {
        if let Ok(mut t) = self.tokens.lock() {
            t.remove(account_id);
        }
    }

    /// A valid access token for the account, refreshing it if needed.
    pub async fn access_token(&self, account: &Account) -> Result<String> {
        if let Some(t) = self.cached_token(&account.id) {
            return Ok(t);
        }
        let _guard = self.refresh_lock.lock().await;
        if let Some(t) = self.cached_token(&account.id) {
            return Ok(t);
        }
        let encrypted = self
            .db(|c| db::get_refresh_token(c, &account.id))?
            .ok_or(Error::ReauthRequired)?;
        let refresh_token = crypt::unprotect_str(&encrypted)?;
        let cfg = self.config();
        let tokens = oauth::refresh(&self.http, &cfg, &refresh_token).await?;
        // Google may return a new refresh token; keep the newest one.
        if let Some(new_rt) = tokens.refresh_token.as_deref().filter(|t| *t != refresh_token) {
            let enc = crypt::protect_str(new_rt)?;
            self.db(|c| db::set_refresh_token(c, &account.id, &enc))?;
        }
        // Google says which scopes the token carries; that's how Relay learns whether an
        // account added before Calendar existed can read calendars yet.
        if let Some(scope) = tokens.scope.as_deref() {
            self.db(|c| db::set_scopes(c, &account.id, scope))?;
        }
        self.cache_token(&account.id, tokens.access_token.clone(), tokens.expires_in);
        Ok(tokens.access_token)
    }
}

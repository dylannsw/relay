<div align="center">

<img src="app-icon.svg" alt="Relay" width="96" height="96" />

# Relay

**All your Gmail and Microsoft inboxes, in one fast Windows app.**

![Windows 11](https://img.shields.io/badge/Windows-11-0078D4?style=flat-square&logo=windows11&logoColor=white)
![Tauri 2](https://img.shields.io/badge/Tauri-2-24C8DB?style=flat-square&logo=tauri&logoColor=white)
![React](https://img.shields.io/badge/React-19-149ECA?style=flat-square&logo=react&logoColor=white)
![Rust](https://img.shields.io/badge/Rust-backend-B7410E?style=flat-square&logo=rust&logoColor=white)
![Personal project](https://img.shields.io/badge/personal-project-71717A?style=flat-square)

</div>

> [!NOTE]
> **This is a personal project.** I built Relay for my own use and share the code so people can look
> at it. It isn't a product: there's no support and no promise it will work for you. See
> [Personal use](#personal-use) below.

---

## Why Relay

I have a personal Gmail, a work account and a school account, and checking three web inboxes got
old. Relay puts them in one list. It stays fast because everything runs locally: a small Rust
backend syncs your mail into a cache on your PC, and the interface only reads from that cache, so
it's instant and still works offline.

## Features

|  |  |
| --- | --- |
| 📥 **One inbox** | Gmail, Outlook.com, and Microsoft work and school accounts in one list, newest first, with a color for each account. |
| 🗂️ **Your way of sorting** | View everything at once, a group (Personal, Work, School), or one account's Inbox, Archived, Deleted and Spam. |
| ⚡ **Keyboard first** | `j` / `k` to move, `e` archive, `r` reply, a <kbd>Ctrl</kbd> <kbd>K</kbd> command bar, and every shortcut can be changed in Settings. |
| 🔒 **Private by design** | Your mail goes straight between your PC and Google or Microsoft. Emails open in a locked-down view (no scripts, remote images off until you allow them), and sign-ins are encrypted with Windows' own data protection. |
| ✉️ **Everything syncs back** | Read, star or flag, archive, delete, reply, reply all, forward and send, all from the right account. |
| 📅 **Calendar** | Google calendars and subscribed calendar feeds in a scrolling day grid: drag to create or move events, RSVP, and color each calendar. |
| ✅ **Tasks** | Your to-do notes from the Tick plugin in your Obsidian vault, edited in place and synced by Obsidian. |
| 📌 **Bookmarks** | A board of saved links, pictures and videos, kept as ordinary notes and attachments in the same vault. |
| 💬 **Chats** | Telegram, through your own API keys: chats and folders, media, stickers, voice messages and reactions. |
| 🧑‍💻 **Code** | Claude Code and Codex sessions in your project folders, run by the CLIs installed on your PC with their own logins. |
| 🎨 **Make it yours** | Light, dark or match Windows, a choice of accent color and font. |
| 🔄 **Updates itself** | Relay checks for new versions and installs them when you say so (Settings → Updates). |

## Built with

- **[Tauri 2](https://tauri.app):** a small native Windows app using the system WebView2. Rust does all the networking and storage.
- **React + TypeScript** with Vite, styled with **[Tailwind CSS v4](https://tailwindcss.com)** and **[shadcn/ui](https://ui.shadcn.com)** components.
- **SQLite** for the local mail cache, **OAuth 2.0 + PKCE** for sign-in, and the **Gmail API** and **Microsoft Graph** for mail.

## Running it yourself

You need Windows 11, [Node.js](https://nodejs.org) 20 or newer, [Rust](https://rustup.rs) (stable, MSVC)
and the Visual Studio C++ Build Tools.

```bash
npm install
npm run app        # launch the desktop app (the UI reloads as you edit)
npm run dev        # the UI alone in a browser, with sample data
```

Rust keeps a build cache in `src-tauri/target` that it never cleans up. `npm run app` warns when it
passes 15 GB; `npm run clean:rust` clears it (the next build then takes a few extra minutes). It also
deletes any installer built there, so copy one out first if you need it.

Relay signs in through **your own** Google and Microsoft app registrations; none are included
here. **[docs/SETUP.md](docs/SETUP.md)** walks through creating them and pasting their IDs into
Settings → Connections.

<details>
<summary><b>Building the installer and releasing updates</b></summary>

<br />

`npm run package` builds a Windows installer in `src-tauri/target/release/bundle/nsis/`. Installs
and updates are signed with a private key kept outside the repo at `~/.tauri/relay.key`. Keep a
backup: without it, installed copies can't be updated.

To release a new version, raise the version number and push the tag it creates:

```bash
npm version patch          # or minor / major; commits and tags, e.g. v0.1.1
git push --follow-tags     # GitHub Actions builds, signs and publishes the release
```

Installed copies find the new version on their next check.

</details>

<details>
<summary><b>Project layout</b></summary>

<br />

```
src/                     React UI
  App.tsx                app state, mail actions and layout (other pages load on first use)
  components/            sidebar, mail list, reader, compose, settings, command bar, and a
                         folder per page: home, calendar, tasks, bookmarks, chats, code
    ui/                  shadcn/ui components
  agent/ bookmarks/ calendar/ tasks/ telegram/
                         each page's state and its calls into the backend
  api.ts                 typed calls into the Rust backend
  updater.ts             version check, download and install
  mock.ts                sample data for `npm run dev` (never part of the app's build)
src-tauri/src/           Rust backend
  commands.rs            mail, calendar, tasks and bookmarks commands the UI calls
  oauth.rs               browser sign-in (loopback + PKCE), token refresh
  gmail.rs / graph.rs    Gmail API and Microsoft Graph clients
  sync.rs                background mail sync
  db.rs                  SQLite cache
  calendar*.rs gcal.rs feeds.rs ics.rs
                         Google Calendar, subscribed feeds and editing events
  tasks.rs bookmarks/    the Obsidian vault's task notes and bookmark collection
  telegram/              Telegram client (grammers, pure Rust)
  agent/                 Claude Code and Codex sessions for the Code page
  watch.rs               change notifications for the vault and the agents' files
  crypt.rs               encryption for saved sign-ins (Windows DPAPI)
  mime.rs                building and parsing messages
```

</details>

## Not there yet

- A Sent folder and conversation threading
- Search covers the mail Relay has downloaded: all of a Gmail account; for a Microsoft one, the newest
  100 in the inbox (by default) and 50 in each other folder
- New mail is checked every couple of minutes rather than pushed instantly
- No desktop notifications yet

## Personal use

Relay is a personal, non-commercial project. The code is public so it can be read; it isn't
offered for reuse, and there's no license attached, so the usual "all rights reserved" applies.

- **Fonts:** Relay bundles [Geist](https://vercel.com/font) and [Inter](https://rsms.me/inter/) (both SIL Open
  Font License). The *SF Pro Rounded* option in Settings is used only if that font is already
  installed on your PC; no Apple fonts are included in this repository or the app.
- **Trademarks:** Gmail and Google are trademarks of Google LLC, and Outlook and Microsoft are
  trademarks of Microsoft Corporation. Relay isn't affiliated with or endorsed by either.

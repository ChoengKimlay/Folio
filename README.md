# Folio

A fast, keyboard-first file manager for Windows, built with Tauri 2 (Rust) and Svelte 5.

## Why Khmer works here

- **Shaping:** filenames are drawn by WebView2. WebView2 shapes complex scripts, so subscripts (ជើង), vowel signs and stacks such as ក្ស្ត្រ come out correctly.
- **Bundled font:** Noto Sans Khmer is built into the app. It is only used for the Khmer Unicode range, so Latin text still uses Segoe UI.
- **Row height:** rows are taller than in Latin-only file managers, so stacked glyphs above and below the line are never cut off.
- **Search and filter:** both normalize to NFC and ignore zero-width spaces (U+200B), which are common in Khmer names. Searching `សៀវភៅ` finds `សៀវ​ភៅ`.
- **Sorting:** names are sorted with Khmer collation rules, and numbers sort naturally (`file 2` comes before `file 10`).
- **Interface language:** the UI is available in Khmer and English (Ctrl+Shift+L). Shortcuts still work while the Khmer keyboard layout is active.

## Build on Windows

1. Install the prerequisites (one time):
   - [Rust](https://rustup.rs). Run `rustup-init.exe` and keep the default (MSVC) toolchain.
   - [Microsoft C++ Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/). Choose the **Desktop development with C++** workload.
   - [Node.js](https://nodejs.org) 20 or newer.
   - WebView2 is already installed on Windows 10 and 11.
2. In this folder, run:
   ```
   npm install
   npm run tauri dev      # run with hot reload while developing
   npm run tauri build    # make the installer
   ```
3. The installer is at `src-tauri\target\release\bundle\nsis\Folio_0.1.0_x64-setup.exe`. It installs for the current user, so it doesn't need admin rights.

## Features

- **Tabs and panes:** tabs, dual pane (F3), and the last session restored on start
- **Filtering and search:** type anywhere to filter the current folder. Press Enter to search subfolders instead. Wildcards work (`*.pdf`).
- **Command palette:** Ctrl+P opens commands, bookmarks, drives and recent folders. Type a path into it to go there.
- **Views:** details view with sortable, resizable columns, and a thumbnail grid
- **Preview pane** (Alt+P or Space): images, video, audio, PDF and text (including UTF-16 files), plus file info
- **File operations:**
  - Copy, cut, paste and move run in the background with progress and a Cancel button.
  - When names collide you choose Replace, Skip or Keep both.
  - Delete sends items to the Recycle Bin. Shift+Del deletes permanently after you confirm.
- **Renaming:** inline rename (F2). With several items selected, F2 opens bulk rename with find/replace, regex, numbering templates and a live preview.
- **Drag and drop:** between folders, panes, tabs, breadcrumbs and bookmarks. Dropping on the same drive moves, otherwise it copies (Ctrl forces a copy). Files dropped in from Explorer are copied.
- **Sidebar:** places, bookmarks (Ctrl+D, drag to reorder) and drives with free-space bars
- **Folder sizes** (Ctrl+Shift+S), and an optional setting to calculate them automatically
- **Auto-refresh:** open folders update when files change outside the app
- **Other actions:** open terminal here (Ctrl+`), Show in File Explorer, Open with…, Properties (Alt+Enter)
- **Appearance:** dark, light or system theme, and adjustable text size

## Keyboard

| Keys | Action |
|---|---|
| Ctrl+P / F1 | Command palette |
| Ctrl+T / Ctrl+W / Ctrl+Shift+T | New / close / reopen tab |
| Ctrl+Tab, Alt+1…9 | Switch tabs |
| F3, Tab | Toggle dual pane, switch pane |
| Ctrl+L | Edit path |
| Ctrl+F / Ctrl+Shift+F | Filter / search subfolders |
| Enter, Ctrl+Enter | Open, open folder in new tab |
| Backspace / Alt+↑, Alt+← / Alt+→ | Up, back / forward |
| F2, Ctrl+F2 | Rename, bulk rename |
| Ctrl+C / Ctrl+X / Ctrl+V | Copy / cut / paste |
| Shift+F5 / Shift+F6 | Copy / move to other pane |
| Del / Shift+Del | Recycle Bin / delete permanently |
| Ctrl+Shift+N / Ctrl+Alt+N | New folder / new file |
| Ctrl+Shift+C | Copy path |
| Ctrl+H, Ctrl+B, Alt+P | Hidden files, sidebar, preview |
| Ctrl+1 / Ctrl+2 | Details / thumbnails |
| Ctrl+Shift+L | ខ្មែរ / English |
| Ctrl+, | Settings |

## Project layout

- `src-tauri/src/`: Rust backend
  - `fsops.rs`: listing, drives, previews, rename, shell actions
  - `search.rs`: recursive search and folder sizes
  - `jobs.rs`: copy, move and delete jobs
  - `watch.rs`: folder change watcher
  - `util.rs`: Khmer-aware matching
- `src/lib/`: front end
  - `store.svelte.ts`: state and actions
  - `commands.ts`: commands and shortcuts
  - `i18n.svelte.ts`: UI strings. To add a language, add another dictionary.
  - `components/`: UI components

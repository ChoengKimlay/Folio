# Folio

Keyboard-first file manager for Windows with proper Khmer support. Tauri 2 (Rust, `src-tauri/`) + Svelte 5 runes + TypeScript (`src/`).

## Commands

- `npm run tauri dev` — run the app with hot reload
- `npm run check` — svelte-check + tsc (runs automatically after edits via `.claude/hooks/check.mjs`)
- `cargo check` in `src-tauri/` — Rust type check (also automatic after `.rs` edits)
- `npm run tauri build` — NSIS installer in `src-tauri/target/release/bundle/nsis/`

There are no tests yet. Pure logic (`util.rs` normalization/matcher, bulk-rename planning) is the place to add `#[cfg(test)]` tests when touching it.

## Layout

- `src-tauri/src/lib.rs` — `AppState` and the `generate_handler!` list of every command
- `fsops.rs` listing/rename/create/open · `jobs.rs` copy/move/delete with progress + cancel · `search.rs` search and folder sizes · `watch.rs` fs watcher · `archive.rs` zip compress/extract jobs · `shell.rs` Windows Explorer context menu, native icons, .lnk shortcuts · `recycle.rs` Recycle Bin (both Windows only) · `util.rs` shared helpers
- `src/lib/api.ts` — typed `invoke` wrappers; UI never calls `invoke` directly
- `src/lib/store.svelte.ts` — app state and actions · `commands.ts` — palette commands + shortcuts · `i18n.svelte.ts` — `en` and `km` strings
- Adding a backend command: use the `add-tauri-command` skill.

## Rules

- **Khmer text:** compare/search names after NFC normalization with U+200B stripped (use the existing `norm` helpers in Rust and TS). Sort with the existing Khmer collation. Don't shrink row heights — stacked Khmer glyphs get clipped.
- **Every UI string goes in both `en` and `km`.** Real Khmer, not English placeholders.
- **Data safety:** delete defaults to the Recycle Bin; permanent delete only after confirmation. Never overwrite silently — go through the conflict flow. Run the `fs-safety-reviewer` agent after changing file operations.
- Blocking filesystem work in commands goes through `blocking(...)`. Release builds use `panic = "abort"`: no `unwrap()` on anything that touches the filesystem.
- Rust code is not `rustfmt`-formatted; don't run `cargo fmt` on the whole crate as part of an unrelated change.
- Don't edit generated files (`Cargo.lock`, `package-lock.json`, `src-tauri/gen/`) — a hook blocks it.

## Driving the running app

`.mcp.json` defines `folio-webview` (Chrome DevTools MCP) which attaches to the app's WebView2. Start the app with the debug port open first:

```powershell
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9222"; npm run tauri dev
```

Dev only — never ship with the debug port.

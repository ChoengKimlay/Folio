---
name: add-tauri-command
description: Add a new Rust backend command to Folio end to end, wiring the Rust fn, lib.rs registration, api.ts wrapper, optional palette command and both en + km UI strings. Use whenever a feature needs something new from the Rust side (filesystem, OS, search, jobs).
---

# Add a Tauri command

A backend feature in Folio touches up to five places. Do them in this order; skipping one compiles fine but fails at runtime ("command not found") or leaves the Khmer UI untranslated.

## 1. Rust function — `src-tauri/src/<module>.rs`

Pick the module by concern: `fsops.rs` (listing, rename/create, open), `jobs.rs` (copy/move/delete with progress), `search.rs` (search, sizes), `watch.rs` (fs watching). Follow the existing shape:

```rust
#[tauri::command]
pub async fn do_thing(path: String) -> R<String> {
    blocking(move || {
        let p = fix_path(&path);
        // ... std::fs work, map errors with `.map_err(es)?`
        Ok(p.to_string_lossy().into_owned())
    })
    .await
}
```

- Blocking filesystem work goes through `blocking(...)`, never directly in the async fn.
- Errors are `String` via `es`; the frontend shows them in a toast.
- Long or cancellable work belongs in `jobs.rs`, using `AppState` generation counters / cancel flags, not a new mechanism.
- Validate user-supplied names with `validate_name`; never build a path from a raw name without it.
- Deleting defaults to the Recycle Bin (`trash` crate). Permanent delete only behind an explicit user confirm.

## 2. Register — `src-tauri/src/lib.rs`

Add `module::do_thing` to `tauri::generate_handler![...]`, next to its module's other entries.

## 3. Typed wrapper — `src/lib/api.ts`

Add to the `api` object. Rust `snake_case` args are passed as `camelCase` keys; structs use `#[serde(rename_all = "camelCase")]` with a matching TS type at the top of the file.

```ts
doThing: (path: string) => invoke<string>('do_thing', { path }),
```

UI code calls `api.doThing`, never `invoke` directly.

## 4. Palette command (only if the user triggers it) — `src/lib/commands.ts`

Add `{ id, label, keys, run }` to `commands`. Check the shortcut isn't already taken (`grep -n "'Ctrl+X'" src/lib/commands.ts`). Wrap failing promises with `.catch(errToast)`.

## 5. Strings — `src/lib/i18n.svelte.ts`

Add every new key to **both** `en` and `km`. `km` is typed as `Dict`, so `npm run check` fails if the Khmer entry is missing. Write real Khmer, not English placeholders; if unsure of a term, ask the user.

## Verify

`cargo check` (in `src-tauri/`) and `npm run check` run automatically after edits via the project hook. For anything touching files on disk, consider running the `fs-safety-reviewer` agent before finishing.

//! Folder watching so open panes refresh when files change outside the app.

use crate::AppState;
use notify::{RecursiveMode, Watcher};
use serde::Serialize;
use std::path::Path;
use tauri::{AppHandle, Emitter, State};

#[derive(Serialize, Clone)]
struct Changed {
    key: String,
    path: String,
}

/// Watch `path` for pane/tab `key`. Replaces any previous watcher for that key.
#[tauri::command]
pub fn watch_dir(app: AppHandle, state: State<'_, AppState>, key: String, path: String) -> Result<(), String> {
    let mut map = state.watchers.lock().unwrap();
    map.remove(&key);
    let (k, p) = (key.clone(), path.clone());
    let mut w = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        if let Ok(ev) = res {
            if !ev.kind.is_access() {
                let _ = app.emit("dir-changed", Changed { key: k.clone(), path: p.clone() });
            }
        }
    })
    .map_err(|e| e.to_string())?;
    w.watch(Path::new(&path), RecursiveMode::NonRecursive).map_err(|e| e.to_string())?;
    map.insert(key, w);
    Ok(())
}

#[tauri::command]
pub fn unwatch_dir(state: State<'_, AppState>, key: String) {
    state.watchers.lock().unwrap().remove(&key);
    crate::search::dir_sizes_cancel(state, key);
}

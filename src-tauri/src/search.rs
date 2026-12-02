//! Recursive search and background folder-size calculation. Results stream to the UI as events.

use crate::util::{fix_path, is_hidden, make_entry, Entry, Matcher};
use crate::AppState;
use serde::Serialize;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, State};
use walkdir::WalkDir;

const MAX_RESULTS: usize = 20_000;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct SearchBatch {
    id: u64,
    entries: Vec<Entry>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct SearchDone {
    id: u64,
    count: usize,
    scanned: usize,
    truncated: bool,
    cancelled: bool,
}

#[tauri::command]
/// `id` comes from the UI so it can match events that arrive before this command returns.
/// Storing it cancels any search still running under an older id.
pub fn search_start(app: AppHandle, state: State<'_, AppState>, id: u64, root: String, query: String, include_hidden: bool) {
    state.search_gen.store(id, Ordering::SeqCst);
    let gen = state.search_gen.clone();
    std::thread::spawn(move || {
        let matcher = Matcher::new(&query);
        let mut batch = Vec::new();
        let mut last = Instant::now();
        let (mut count, mut scanned) = (0usize, 0usize);
        let mut cancelled = false;
        let walker = WalkDir::new(fix_path(&root)).follow_links(false).min_depth(1).into_iter().filter_entry(|e| {
            include_hidden || e.metadata().map(|m| !is_hidden(&e.file_name().to_string_lossy(), &m)).unwrap_or(true)
        });
        for e in walker {
            if gen.load(Ordering::Relaxed) != id {
                cancelled = true;
                break;
            }
            let Ok(e) = e else { continue };
            scanned += 1;
            if matcher.is_match(&e.file_name().to_string_lossy()) {
                if let Ok(md) = e.metadata() {
                    batch.push(make_entry(e.path(), &md, e.path_is_symlink()));
                    count += 1;
                }
            }
            if !batch.is_empty() && (batch.len() >= 200 || last.elapsed() > Duration::from_millis(120)) {
                let _ = app.emit("search-batch", SearchBatch { id, entries: std::mem::take(&mut batch) });
                last = Instant::now();
            }
            if count >= MAX_RESULTS {
                break;
            }
        }
        if !batch.is_empty() && !cancelled {
            let _ = app.emit("search-batch", SearchBatch { id, entries: batch });
        }
        let _ = app.emit("search-done", SearchDone { id, count, scanned, truncated: count >= MAX_RESULTS, cancelled });
    });
}

#[tauri::command]
/// Cancels only search `id`: a cancel that reaches us after a newer `search_start` must not kill that search.
pub fn search_cancel(state: State<'_, AppState>, id: u64) {
    let _ = state.search_gen.compare_exchange(id, 0, Ordering::SeqCst, Ordering::SeqCst);
}

// ---------------------------------------------------------------- folder sizes

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DirSize {
    path: String,
    size: u64,
    files: u64,
    dirs: u64,
}

fn measure(path: &str, keep_going: impl Fn() -> bool) -> DirSize {
    let (mut size, mut files, mut dirs) = (0u64, 0u64, 0u64);
    for e in WalkDir::new(fix_path(path)).follow_links(false).min_depth(1).into_iter().flatten() {
        if (files + dirs) % 512 == 0 && !keep_going() {
            break;
        }
        if e.file_type().is_dir() {
            dirs += 1;
        } else if let Ok(md) = e.metadata() {
            files += 1;
            size += md.len();
        }
    }
    DirSize { path: path.to_string(), size, files, dirs }
}

/// Size of a single folder (for the properties panel).
#[tauri::command]
pub async fn folder_size(path: String) -> Result<DirSize, String> {
    tauri::async_runtime::spawn_blocking(move || measure(&path, || true)).await.map_err(|e| e.to_string())
}

/// Compute sizes for many folders in the background; each result arrives as a "dir-size" event.
/// Starting a new run for `key` (a tab) cancels that tab's previous run only, so panes don't stop each other.
#[tauri::command]
pub fn dir_sizes_start(app: AppHandle, state: State<'_, AppState>, key: String, paths: Vec<String>) -> u64 {
    let gen = state.size_runs.lock().unwrap_or_else(|e| e.into_inner()).entry(key).or_default().clone();
    let id = gen.fetch_add(1, Ordering::SeqCst) + 1;
    std::thread::spawn(move || {
        for p in paths {
            if gen.load(Ordering::Relaxed) != id {
                return;
            }
            let ds = measure(&p, || gen.load(Ordering::Relaxed) == id);
            if gen.load(Ordering::Relaxed) == id {
                let _ = app.emit("dir-size", ds);
            }
        }
    });
    id
}

/// Stop tab `key`'s folder-size run, if any (also done when the tab stops watching: closed or left the folder).
#[tauri::command]
pub fn dir_sizes_cancel(state: State<'_, AppState>, key: String) {
    if let Some(gen) = state.size_runs.lock().unwrap_or_else(|e| e.into_inner()).remove(&key) {
        gen.fetch_add(1, Ordering::SeqCst);
    }
}

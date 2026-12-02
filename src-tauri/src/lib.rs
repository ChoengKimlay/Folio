mod archive;
mod fsops;
#[cfg(windows)]
mod recycle;
#[cfg(windows)]
mod shell;
mod jobs;
mod search;
mod util;
mod watch;

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64};
use std::sync::{Arc, Mutex};

pub struct AppState {
    pub search_gen: Arc<AtomicU64>,
    /// folder-size scans, one per tab key: a newer run for the key (or a cancel) stops the older one
    pub size_runs: Mutex<HashMap<String, Arc<AtomicU64>>>,
    pub next_job: AtomicU64,
    pub jobs: Arc<Mutex<HashMap<u64, Arc<AtomicBool>>>>,
    pub watchers: Mutex<HashMap<String, notify::RecommendedWatcher>>,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(AppState {
            search_gen: Arc::new(AtomicU64::new(0)),
            size_runs: Mutex::new(HashMap::new()),
            next_job: AtomicU64::new(0),
            jobs: Arc::new(Mutex::new(HashMap::new())),
            watchers: Mutex::new(HashMap::new()),
        })
        .invoke_handler(tauri::generate_handler![
            fsops::list_dir,
            fsops::stat,
            fsops::resolve_path,
            fsops::get_drives,
            fsops::get_places,
            fsops::disk_space,
            fsops::read_preview,
            fsops::create_folder,
            fsops::create_file,
            fsops::rename_path,
            fsops::bulk_rename,
            fsops::open_path,
            fsops::open_with,
            fsops::reveal_in_system,
            fsops::open_terminal,
            search::search_start,
            search::search_cancel,
            search::folder_size,
            search::dir_sizes_start,
            search::dir_sizes_cancel,
            jobs::check_conflicts,
            jobs::start_job,
            jobs::cancel_job,
            watch::watch_dir,
            watch::unwatch_dir,
            #[cfg(windows)]
            shell::shell_menu,
            #[cfg(windows)]
            shell::shell_menu_items,
            #[cfg(windows)]
            shell::shell_menu_invoke,
            #[cfg(windows)]
            shell::shell_menu_close,
            #[cfg(windows)]
            shell::file_icons,
            #[cfg(windows)]
            shell::drag_out,
            #[cfg(windows)]
            shell::thumbnails,
            #[cfg(windows)]
            shell::create_shortcuts,
            #[cfg(windows)]
            recycle::bin_list,
            #[cfg(windows)]
            recycle::bin_restore,
            #[cfg(windows)]
            recycle::bin_purge,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Folio");
}

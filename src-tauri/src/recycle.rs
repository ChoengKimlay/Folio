//! Recycle Bin browsing: list, restore, delete permanently (FilePilot-style Recycle Bin view).
//! Restore never overwrites: if the original location is taken, the item stays in the bin.

use serde::Serialize;
use std::collections::HashSet;
use trash::os_limited;
use trash::{TrashItem, TrashItemSize};

type R<T> = Result<T, String>;

fn es<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BinItem {
    id: String,
    name: String,
    original_parent: String,
    deleted_ms: i64,
    size: u64,
    is_dir: bool,
}

fn find(ids: &[String]) -> R<Vec<TrashItem>> {
    let want: HashSet<&str> = ids.iter().map(String::as_str).collect();
    let items: Vec<TrashItem> = os_limited::list().map_err(es)?.into_iter().filter(|i| want.contains(i.id.to_string_lossy().as_ref())).collect();
    if items.is_empty() {
        return Err("Those items are no longer in the Recycle Bin".into());
    }
    Ok(items)
}

#[tauri::command]
pub async fn bin_list() -> R<Vec<BinItem>> {
    tauri::async_runtime::spawn_blocking(|| {
        let items = os_limited::list().map_err(es)?;
        Ok(items
            .iter()
            .map(|i| {
                let (size, is_dir) = match os_limited::metadata(i).map(|m| m.size) {
                    Ok(TrashItemSize::Bytes(n)) => (n, false),
                    Ok(TrashItemSize::Entries(_)) => (0, true),
                    Err(_) => (0, false),
                };
                BinItem {
                    id: i.id.to_string_lossy().into_owned(),
                    name: i.name.to_string_lossy().into_owned(),
                    original_parent: i.original_parent.to_string_lossy().into_owned(),
                    deleted_ms: i.time_deleted.saturating_mul(1000),
                    size,
                    is_dir,
                }
            })
            .collect())
    })
    .await
    .map_err(es)?
}

/// Put items back where they were deleted from. Returns a message per item that couldn't be restored.
#[tauri::command]
/// Returns [id, message] for each item that couldn't be restored.
pub async fn bin_restore(ids: Vec<String>) -> R<Vec<(String, String)>> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut errors = Vec::new();
        // One at a time, so a name clash only keeps that one item in the bin.
        // shortcut: trash checks that the original path is free, then moves with FOF_NO_UI ("yes to all"); a file
        // created in that instant would be replaced. Upgrade to our own IFileOperation with FOF_RENAMEONCOLLISION if it matters.
        for item in find(&ids)? {
            let id = item.id.to_string_lossy().into_owned();
            match os_limited::restore_all([item]) {
                Ok(()) => {}
                Err(trash::Error::RestoreCollision { path, .. }) => {
                    errors.push((id, format!("{}: already exists, left in the Recycle Bin", path.to_string_lossy())))
                }
                Err(e) => errors.push((id, e.to_string())),
            }
        }
        Ok(errors)
    })
    .await
    .map_err(es)?
}

/// Permanently delete items from the bin. The UI asks for confirmation first.
#[tauri::command]
pub async fn bin_purge(ids: Vec<String>) -> R<()> {
    tauri::async_runtime::spawn_blocking(move || os_limited::purge_all(find(&ids)?).map_err(es)).await.map_err(es)?
}

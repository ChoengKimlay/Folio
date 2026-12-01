//! Background file operations (copy / move / recycle / delete) with progress, cancel and conflicts.

use crate::util::{fix_path, unique_path};
use crate::AppState;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, State};

#[derive(Deserialize, Serialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum JobKind {
    Copy,
    Move,
    Trash,
    Delete,
}

#[derive(Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Conflict {
    Rename,
    Overwrite,
    Skip,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Progress {
    id: u64,
    kind: JobKind,
    total_bytes: u64,
    done_bytes: u64,
    total_items: u64,
    done_items: u64,
    current: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Done {
    id: u64,
    kind: JobKind,
    errors: Vec<String>,
    cancelled: bool,
    dest: Option<String>,
    sources: Vec<String>,
}

struct Ctx {
    app: AppHandle,
    cancel: Arc<AtomicBool>,
    p: Progress,
    last: Instant,
    errors: Vec<String>,
}

impl Ctx {
    fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::Relaxed)
    }
    fn tick(&mut self, force: bool) {
        if force || self.last.elapsed() > Duration::from_millis(100) {
            let _ = self.app.emit("job-progress", self.p.clone());
            self.last = Instant::now();
        }
    }
    fn err(&mut self, path: &Path, e: impl std::fmt::Display) {
        if self.errors.len() < 50 {
            self.errors.push(format!("{}: {e}", path.to_string_lossy()));
        }
    }
}

/// Names in `dest` that would collide with the sources (ignores pasting into the same folder).
#[tauri::command]
pub fn check_conflicts(sources: Vec<String>, dest: String) -> Vec<String> {
    let dest = fix_path(&dest);
    sources
        .iter()
        .filter_map(|s| {
            let s = Path::new(s);
            if s.parent() == Some(dest.as_path()) {
                return None;
            }
            let name = s.file_name()?;
            dest.join(name).exists().then(|| name.to_string_lossy().into_owned())
        })
        .collect()
}

#[tauri::command]
pub fn start_job(
    app: AppHandle,
    state: State<'_, AppState>,
    kind: JobKind,
    sources: Vec<String>,
    dest: Option<String>,
    conflict: Option<Conflict>,
) -> Result<u64, String> {
    if sources.is_empty() {
        return Err("Nothing selected".into());
    }
    if matches!(kind, JobKind::Copy | JobKind::Move) && dest.is_none() {
        return Err("No destination".into());
    }
    let id = state.next_job.fetch_add(1, Ordering::SeqCst) + 1;
    let cancel = Arc::new(AtomicBool::new(false));
    state.jobs.lock().unwrap().insert(id, cancel.clone());
    let jobs = state.jobs.clone();
    let conflict = conflict.unwrap_or(Conflict::Rename);

    std::thread::spawn(move || {
        let mut cx = Ctx {
            app: app.clone(),
            cancel,
            p: Progress { id, kind, total_bytes: 0, done_bytes: 0, total_items: 0, done_items: 0, current: String::new() },
            last: Instant::now(),
            errors: Vec::new(),
        };
        let srcs: Vec<PathBuf> = sources.iter().map(PathBuf::from).collect();
        let dest_path = dest.as_deref().map(fix_path);

        match kind {
            JobKind::Copy | JobKind::Move => run_transfer(&mut cx, kind, &srcs, dest_path.as_deref().unwrap(), conflict),
            JobKind::Trash => {
                cx.p.total_items = srcs.len() as u64;
                for s in &srcs {
                    if cx.cancelled() {
                        break;
                    }
                    cx.p.current = s.to_string_lossy().into_owned();
                    cx.tick(false);
                    if let Err(e) = trash::delete(s) {
                        cx.err(s, e);
                    }
                    cx.p.done_items += 1;
                }
            }
            JobKind::Delete => {
                cx.p.total_items = srcs.len() as u64;
                for s in &srcs {
                    if cx.cancelled() {
                        break;
                    }
                    cx.p.current = s.to_string_lossy().into_owned();
                    cx.tick(false);
                    let r = match fs::symlink_metadata(s) {
                        Ok(m) if m.is_dir() => fs::remove_dir_all(s),
                        Ok(_) => fs::remove_file(s),
                        Err(e) => Err(e),
                    };
                    if let Err(e) = r {
                        cx.err(s, e);
                    }
                    cx.p.done_items += 1;
                }
            }
        }
        cx.tick(true);
        jobs.lock().unwrap().remove(&id);
        let cancelled = cx.cancelled();
        let _ = app.emit("job-done", Done { id, kind, errors: cx.errors, cancelled, dest, sources });
    });
    Ok(id)
}

#[tauri::command]
pub fn cancel_job(state: State<'_, AppState>, id: u64) {
    if let Some(c) = state.jobs.lock().unwrap().get(&id) {
        c.store(true, Ordering::SeqCst);
    }
}

// ---------------------------------------------------------------- copy / move

fn scan(path: &Path, bytes: &mut u64, items: &mut u64) {
    for e in walkdir::WalkDir::new(path).follow_links(false).into_iter().flatten() {
        *items += 1;
        if e.file_type().is_file() {
            if let Ok(m) = e.metadata() {
                *bytes += m.len();
            }
        }
    }
}

fn run_transfer(cx: &mut Ctx, kind: JobKind, srcs: &[PathBuf], dest: &Path, policy: Conflict) {
    // Totals for the progress bar
    for s in srcs {
        scan(s, &mut cx.p.total_bytes, &mut cx.p.total_items);
    }
    cx.tick(true);

    for src in srcs {
        if cx.cancelled() {
            return;
        }
        let Some(name) = src.file_name() else { continue };
        if src.is_dir() && dest.starts_with(src) {
            cx.err(src, "can't copy or move a folder into itself");
            continue;
        }
        let same_folder = src.parent() == Some(dest);
        if same_folder && kind == JobKind::Move {
            continue; // moving onto itself is a no-op
        }
        let mut target = dest.join(name);
        if target.exists() {
            match (same_folder, policy) {
                (true, _) | (false, Conflict::Rename) => target = unique_path(dest, &name.to_string_lossy()),
                (false, Conflict::Skip) => {
                    let (mut b, mut i) = (0, 0);
                    scan(src, &mut b, &mut i);
                    cx.p.done_bytes += b;
                    cx.p.done_items += i;
                    continue;
                }
                (false, Conflict::Overwrite) => {}
            }
        }

        if kind == JobKind::Move {
            // Fast path: same volume rename
            let can_rename = !target.exists() || (target.is_file() && src.is_file());
            if can_rename {
                if target.is_file() {
                    let _ = fs::remove_file(&target);
                }
                if fs::rename(src, &target).is_ok() {
                    let (mut b, mut i) = (0, 0);
                    scan(&target, &mut b, &mut i);
                    cx.p.done_bytes += b;
                    cx.p.done_items += i;
                    cx.tick(false);
                    continue;
                }
            }
        }

        let errors_before = cx.errors.len();
        copy_tree(cx, src, &target);
        if kind == JobKind::Move && !cx.cancelled() && cx.errors.len() == errors_before {
            let r = if src.is_dir() { fs::remove_dir_all(src) } else { fs::remove_file(src) };
            if let Err(e) = r {
                cx.err(src, e);
            }
        }
    }
}

fn copy_tree(cx: &mut Ctx, src: &Path, dst: &Path) {
    if cx.cancelled() {
        return;
    }
    let md = match fs::metadata(src) {
        Ok(m) => m,
        Err(e) => return cx.err(src, e),
    };
    if md.is_dir() {
        if let Err(e) = fs::create_dir_all(dst) {
            return cx.err(dst, e);
        }
        cx.p.done_items += 1;
        let rd = match fs::read_dir(src) {
            Ok(r) => r,
            Err(e) => return cx.err(src, e),
        };
        for de in rd.flatten() {
            copy_tree(cx, &de.path(), &dst.join(de.file_name()));
            if cx.cancelled() {
                return;
            }
        }
    } else {
        cx.p.current = src.to_string_lossy().into_owned();
        if let Err(e) = copy_file(cx, src, dst, &md) {
            let _ = fs::remove_file(dst);
            if !cx.cancelled() {
                cx.err(src, e);
            }
        }
        cx.p.done_items += 1;
        cx.tick(false);
    }
}

fn copy_file(cx: &mut Ctx, src: &Path, dst: &Path, md: &fs::Metadata) -> std::io::Result<()> {
    let mut r = fs::File::open(src)?;
    let mut w = fs::File::create(dst)?;
    let mut buf = vec![0u8; 1 << 20];
    loop {
        if cx.cancelled() {
            return Err(std::io::Error::other("cancelled"));
        }
        let n = r.read(&mut buf)?;
        if n == 0 {
            break;
        }
        w.write_all(&buf[..n])?;
        cx.p.done_bytes += n as u64;
        cx.tick(false);
    }
    if let Ok(t) = md.modified() {
        let _ = w.set_modified(t);
    }
    if md.permissions().readonly() {
        let _ = fs::set_permissions(dst, md.permissions());
    }
    Ok(())
}

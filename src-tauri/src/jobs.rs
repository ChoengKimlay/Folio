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
    Compress,
    Extract,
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
pub(crate) struct Progress {
    id: u64,
    kind: JobKind,
    pub(crate) total_bytes: u64,
    pub(crate) done_bytes: u64,
    pub(crate) total_items: u64,
    pub(crate) done_items: u64,
    pub(crate) current: String,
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
    /// [source, result] for each item that fully succeeded (result: where a copy/move put it, "" for trash), for undo
    done: Vec<(String, String)>,
}

pub(crate) struct Ctx {
    app: Option<AppHandle>, // None in tests
    cancel: Arc<AtomicBool>,
    pub(crate) p: Progress,
    last: Instant,
    errors: Vec<String>,
    /// Every failure, including those past the 50 kept in `errors`. A move only deletes its
    /// source when this didn't change, so it must never stop counting.
    failed: u64,
    /// see `Done::done`
    pub(crate) done: Vec<(String, String)>,
}

impl Ctx {
    pub(crate) fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::Relaxed)
    }
    pub(crate) fn tick(&mut self, force: bool) {
        if force || self.last.elapsed() > Duration::from_millis(100) {
            if let Some(app) = &self.app {
                let _ = app.emit("job-progress", self.p.clone());
            }
            self.last = Instant::now();
        }
    }
    pub(crate) fn err(&mut self, path: &Path, e: impl std::fmt::Display) {
        self.failed += 1;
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
    if matches!(kind, JobKind::Copy | JobKind::Move | JobKind::Compress | JobKind::Extract) && dest.is_none() {
        return Err("No destination".into());
    }
    if dest.as_deref().is_some_and(|d| !fix_path(d).is_absolute()) {
        return Err("Invalid destination".into());
    }
    if kind == JobKind::Move {
        // a folder-size scan holds handles inside the folders it walks, and Windows won't rename a folder
        // with open handles inside: stop the scans so a same-drive move stays a rename (the UI restarts them after)
        for (_, gen) in state.size_runs.lock().unwrap_or_else(|e| e.into_inner()).drain() {
            gen.fetch_add(1, Ordering::SeqCst);
        }
    }
    let id = state.next_job.fetch_add(1, Ordering::SeqCst) + 1;
    let cancel = Arc::new(AtomicBool::new(false));
    state.jobs.lock().unwrap().insert(id, cancel.clone());
    let jobs = state.jobs.clone();
    let conflict = conflict.unwrap_or(Conflict::Rename);

    std::thread::spawn(move || {
        let mut cx = Ctx {
            app: Some(app.clone()),
            cancel,
            p: Progress { id, kind, total_bytes: 0, done_bytes: 0, total_items: 0, done_items: 0, current: String::new() },
            last: Instant::now(),
            errors: Vec::new(),
            failed: 0,
            done: Vec::new(),
        };
        let srcs: Vec<PathBuf> = sources.iter().map(PathBuf::from).collect();
        let dest_path = dest.as_deref().map(fix_path);

        match kind {
            JobKind::Copy | JobKind::Move => run_transfer(&mut cx, kind, &srcs, dest_path.as_deref().unwrap(), conflict),
            JobKind::Compress => crate::archive::compress(&mut cx, &srcs, dest_path.as_deref().unwrap()),
            JobKind::Extract => crate::archive::extract(&mut cx, &srcs, dest_path.as_deref().unwrap()),
            JobKind::Trash => {
                cx.p.total_items = srcs.len() as u64;
                for s in &srcs {
                    if cx.cancelled() {
                        break;
                    }
                    cx.p.current = s.to_string_lossy().into_owned();
                    cx.tick(false);
                    // when it went to the bin (ms), so undo restores this entry and not an older one with the same path
                    let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
                    match trash::delete(s) {
                        Ok(()) => cx.done.push((s.to_string_lossy().into_owned(), at.to_string())),
                        Err(e) => cx.err(s, e),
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
        let _ = app.emit("job-done", Done { id, kind, errors: cx.errors, cancelled, dest, sources, done: cx.done });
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

/// `child` is `dir` or inside it. Case-insensitive on Windows, where C:\Foo and c:\foo are one folder.
fn inside(child: &Path, dir: &Path) -> bool {
    if cfg!(windows) {
        let low = |p: &Path| PathBuf::from(p.to_string_lossy().to_lowercase());
        low(child).starts_with(low(dir))
    } else {
        child.starts_with(dir)
    }
}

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
        if src.is_dir() && inside(dest, src) {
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
        // replacing or merging into something that was there: undo can't tell it apart, so it isn't recorded
        let existed = target.exists();

        if kind == JobKind::Move {
            // Fast path: same volume rename
            let can_rename = !target.exists() || (target.is_file() && src.is_file());
            if can_rename {
                // rename replaces an existing file in one step; deleting it first would lose it if the rename then failed
                // a just-cancelled size scan may hold its handle a moment longer: retry briefly before copying
                let mut renamed = false;
                for i in 0..4 {
                    match fs::rename(src, &target) {
                        Ok(()) => {
                            renamed = true;
                            break;
                        }
                        // ERROR_NOT_SAME_DEVICE: another drive, only a copy will do
                        Err(e) if e.raw_os_error() == Some(17) => break,
                        Err(_) if i < 3 => std::thread::sleep(std::time::Duration::from_millis(100)),
                        Err(_) => {}
                    }
                }
                if renamed {
                    if !existed {
                        cx.done.push((src.to_string_lossy().into_owned(), target.to_string_lossy().into_owned()));
                    }
                    let (mut b, mut i) = (0, 0);
                    scan(&target, &mut b, &mut i);
                    cx.p.done_bytes += b;
                    cx.p.done_items += i;
                    cx.tick(false);
                    continue;
                }
            }
        }

        let failed_before = cx.failed;
        // durable: data must be on disk before a move deletes its source
        copy_tree(cx, src, &target, policy == Conflict::Overwrite, kind == JobKind::Move);
        if !cx.cancelled() && cx.failed == failed_before {
            let r = if kind == JobKind::Move { if src.is_dir() { fs::remove_dir_all(src) } else { fs::remove_file(src) } } else { Ok(()) };
            match r {
                Ok(()) if !existed => cx.done.push((src.to_string_lossy().into_owned(), target.to_string_lossy().into_owned())),
                Ok(()) => {}
                Err(e) => cx.err(src, e),
            }
        }
    }
}

/// Copy a file or folder. `overwrite`: an existing file at the destination may be replaced.
/// `durable`: flush each file to disk (moves, and replacing an existing file, need it).
fn copy_tree(cx: &mut Ctx, src: &Path, dst: &Path, overwrite: bool, durable: bool) {
    if cx.cancelled() {
        return;
    }
    let md = match fs::metadata(src) {
        Ok(m) => m,
        Err(e) => return cx.err(src, e),
    };
    // Never descend through folder links / junctions: they can point at a parent (endless copy)
    // or somewhere huge (C:\). File links are fine: their content is copied.
    // is_symlink() covers junctions too, but not OneDrive placeholders (those must still copy).
    let is_link = fs::symlink_metadata(src).map(|m| m.file_type().is_symlink()).unwrap_or(false);
    if md.is_dir() && is_link {
        return cx.err(src, "folder links are not copied");
    }
    if md.is_dir() {
        if let Err(e) = fs::create_dir_all(dst) {
            return cx.err(dst, e);
        }
        cx.p.done_items += 1;
        let rd = match fs::read_dir(src) {
            Ok(r) => r,
            Err(e) => return cx.err(src, e),
        };
        for de in rd {
            // a listing error mid-folder must count as a failure, or a move would delete what it never copied
            let de = match de {
                Ok(de) => de,
                Err(e) => {
                    cx.err(src, e);
                    continue;
                }
            };
            copy_tree(cx, &de.path(), &dst.join(de.file_name()), overwrite, durable);
            if cx.cancelled() {
                return;
            }
        }
    } else {
        cx.p.current = src.to_string_lossy().into_owned();
        if let Err(e) = copy_file(cx, src, dst, &md, overwrite, durable) {
            if !cx.cancelled() {
                cx.err(src, e);
            }
        }
        cx.p.done_items += 1;
        cx.tick(false);
    }
}

/// Copy into a temp file next to `dst`, then rename it into place. The destination is only
/// touched once the copy is complete, so a failed or cancelled copy never damages an existing file.
fn copy_file(cx: &mut Ctx, src: &Path, dst: &Path, md: &fs::Metadata, overwrite: bool, durable: bool) -> std::io::Result<()> {
    let mut r = fs::File::open(src)?;
    let dir = dst.parent().ok_or_else(|| std::io::Error::other("no parent folder"))?;
    let tmp = unique_path(dir, &format!(".folio-copy-{}-{}.tmp", std::process::id(), cx.p.id));
    let mut w = fs::File::create_new(&tmp)?;
    let res = (|| {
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
        if durable || dst.exists() {
            w.sync_all()?; // the rename is journaled, the data isn't: flush before replacing anything
        }
        drop(w);
        if !overwrite && dst.exists() {
            // appeared since we picked the name: keep it
            return Err(std::io::Error::new(std::io::ErrorKind::AlreadyExists, "a file with this name already exists"));
        }
        fs::rename(&tmp, dst)?; // replaces an existing file (Overwrite) in one step
        if md.permissions().readonly() {
            let _ = fs::set_permissions(dst, md.permissions());
        }
        Ok(())
    })();
    if res.is_err() {
        let _ = fs::remove_file(&tmp); // only ever our own temp file
    }
    res
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ctx() -> Ctx {
        Ctx {
            app: None,
            cancel: Arc::new(AtomicBool::new(false)),
            p: Progress { id: 0, kind: JobKind::Copy, total_bytes: 0, done_bytes: 0, total_items: 0, done_items: 0, current: String::new() },
            last: Instant::now(),
            errors: Vec::new(),
            failed: 0,
            done: Vec::new(),
        }
    }

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("folio-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn no_temp_left(d: &Path) {
        assert!(fs::read_dir(d).unwrap().flatten().all(|e| !e.file_name().to_string_lossy().starts_with(".folio-copy")));
    }

    #[test]
    fn overwrite_replaces_and_cleans_up() {
        let d = dir("ow");
        fs::write(d.join("a.txt"), "new").unwrap();
        fs::create_dir(d.join("out")).unwrap();
        fs::write(d.join("out/a.txt"), "old").unwrap();
        let mut cx = ctx();
        copy_tree(&mut cx, &d.join("a.txt"), &d.join("out/a.txt"), true, false);
        assert!(cx.errors.is_empty(), "{:?}", cx.errors);
        assert_eq!(fs::read_to_string(d.join("out/a.txt")).unwrap(), "new");
        no_temp_left(&d.join("out"));
    }

    #[test]
    fn cancelled_replace_keeps_old_file() {
        let d = dir("cancel");
        fs::write(d.join("a.txt"), "new").unwrap();
        fs::write(d.join("b.txt"), "old").unwrap();
        let mut cx = ctx();
        cx.cancel.store(true, Ordering::SeqCst);
        let md = fs::metadata(d.join("a.txt")).unwrap();
        assert!(copy_file(&mut cx, &d.join("a.txt"), &d.join("b.txt"), &md, true, false).is_err());
        assert_eq!(fs::read_to_string(d.join("b.txt")).unwrap(), "old");
        no_temp_left(&d);
    }

    #[test]
    fn no_overwrite_keeps_file_that_appeared() {
        let d = dir("race");
        fs::write(d.join("a.txt"), "new").unwrap();
        fs::write(d.join("b.txt"), "theirs").unwrap();
        let mut cx = ctx();
        let md = fs::metadata(d.join("a.txt")).unwrap();
        assert!(copy_file(&mut cx, &d.join("a.txt"), &d.join("b.txt"), &md, false, false).is_err());
        assert_eq!(fs::read_to_string(d.join("b.txt")).unwrap(), "theirs");
        no_temp_left(&d);
    }

    /// Open `p` with no sharing, like Word does with an open document.
    #[cfg(windows)]
    fn lock(p: &Path) -> fs::File {
        use std::os::windows::fs::OpenOptionsExt;
        fs::OpenOptions::new().read(true).write(true).share_mode(0).open(p).unwrap()
    }

    #[cfg(windows)]
    #[test]
    fn replace_with_locked_source_keeps_destination() {
        let d = dir("locked");
        fs::write(d.join("a.txt"), "new").unwrap();
        fs::create_dir(d.join("out")).unwrap();
        fs::write(d.join("out/a.txt"), "old").unwrap();
        let _held = lock(&d.join("a.txt"));
        let mut cx = ctx();
        run_transfer(&mut cx, JobKind::Copy, &[d.join("a.txt")], &d.join("out"), Conflict::Overwrite);
        assert_eq!(cx.errors.len(), 1);
        assert_eq!(fs::read_to_string(d.join("out/a.txt")).unwrap(), "old");
        no_temp_left(&d.join("out"));
    }

    #[cfg(windows)]
    #[test]
    fn move_replace_with_locked_source_keeps_both() {
        let d = dir("mvlocked");
        fs::write(d.join("a.txt"), "new").unwrap();
        fs::create_dir(d.join("out")).unwrap();
        fs::write(d.join("out/a.txt"), "old").unwrap();
        let held = lock(&d.join("a.txt"));
        let mut cx = ctx();
        run_transfer(&mut cx, JobKind::Move, &[d.join("a.txt")], &d.join("out"), Conflict::Overwrite);
        drop(held);
        assert!(!cx.errors.is_empty());
        assert_eq!(fs::read_to_string(d.join("out/a.txt")).unwrap(), "old");
        assert_eq!(fs::read_to_string(d.join("a.txt")).unwrap(), "new");
    }

    #[cfg(windows)]
    #[test]
    fn junction_loop_is_not_followed() {
        let d = dir("junction");
        let src = d.join("src");
        fs::create_dir_all(src.join("real")).unwrap();
        fs::write(src.join("real/f.txt"), "x").unwrap();
        // src\loop -> src : following it would copy forever
        let ok = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(src.join("loop"))
            .arg(&src)
            .output()
            .unwrap()
            .status
            .success();
        assert!(ok, "mklink /J failed");
        assert!(fs::symlink_metadata(src.join("loop")).unwrap().file_type().is_symlink(), "junction not seen as a link");
        let mut cx = ctx();
        copy_tree(&mut cx, &src, &d.join("copy"), false, false);
        assert_eq!(fs::read_to_string(d.join("copy/real/f.txt")).unwrap(), "x");
        assert!(!d.join("copy/loop").exists());
        assert_eq!(cx.errors.len(), 1, "{:?}", cx.errors);
    }

    #[cfg(windows)]
    #[test]
    fn move_keeps_source_after_many_errors() {
        // Past 50 logged errors a failure used to go uncounted, so the move deleted its source.
        let d = dir("manyerr");
        let src = d.join("src");
        fs::create_dir_all(&src).unwrap();
        fs::write(src.join("z_locked.txt"), "a").unwrap();
        fs::write(src.join("a_other.txt"), "b").unwrap();
        fs::create_dir(d.join("out")).unwrap();
        let held = lock(&src.join("z_locked.txt")); // the folder can't be renamed, and this file can't be read
        let mut cx = ctx();
        for _ in 0..50 {
            cx.err(&d, "earlier failure");
        }
        run_transfer(&mut cx, JobKind::Move, &[src.clone()], &d.join("out"), Conflict::Rename);
        drop(held);
        assert!(src.join("a_other.txt").exists(), "source deleted after a failed copy");
        assert!(src.join("z_locked.txt").exists());
    }

    #[test]
    fn done_lists_where_each_item_went() {
        let d = dir("done");
        fs::write(d.join("a.txt"), "a").unwrap();
        fs::create_dir(d.join("out")).unwrap();
        fs::write(d.join("out").join("a.txt"), "old").unwrap();
        let mut cx = ctx();
        run_transfer(&mut cx, JobKind::Copy, &[d.join("a.txt")], &d.join("out"), Conflict::Rename);
        // "keep both" gave it another name: undo must see that name, not out.txt
        assert_eq!(cx.done.len(), 1);
        assert_eq!(cx.done[0].0, d.join("a.txt").to_string_lossy());
        assert_ne!(cx.done[0].1, d.join("out").join("a.txt").to_string_lossy());
        assert!(Path::new(&cx.done[0].1).exists());
        let mut cx = ctx();
        run_transfer(&mut cx, JobKind::Move, &[d.join("a.txt")], &d.join("out"), Conflict::Skip);
        assert!(cx.done.is_empty(), "a skipped item isn't done");
        // replacing what was there: undo would trash or move the destination's own contents, so it isn't recorded
        fs::create_dir_all(d.join("src").join("Photos")).unwrap();
        fs::write(d.join("src").join("Photos").join("new.jpg"), "n").unwrap();
        fs::create_dir_all(d.join("out").join("Photos")).unwrap();
        fs::write(d.join("out").join("Photos").join("old.jpg"), "o").unwrap();
        let mut cx = ctx();
        run_transfer(&mut cx, JobKind::Copy, &[d.join("src").join("Photos")], &d.join("out"), Conflict::Overwrite);
        assert!(d.join("out").join("Photos").join("new.jpg").exists());
        assert!(cx.done.is_empty(), "a merge into an existing folder isn't done");
    }

    #[test]
    fn into_itself_ignores_case() {
        let d = dir("self");
        let src = d.join("Foo");
        fs::create_dir_all(src.join("sub")).unwrap();
        let dest = PathBuf::from(src.join("sub").to_string_lossy().to_lowercase());
        let mut cx = ctx();
        run_transfer(&mut cx, JobKind::Copy, &[src.clone()], &dest, Conflict::Rename);
        assert_eq!(cx.errors.len(), 1, "{:?}", cx.errors);
        assert!(!src.join("sub").join("Foo").exists());
    }
}

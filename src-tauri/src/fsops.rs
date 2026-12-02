//! Folder listing, drives, places, previews, rename/create, open/terminal.

use crate::util::{entry_for, fix_path, make_entry, unique_path, Entry};
use serde::Serialize;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Command;

type R<T> = Result<T, String>;

fn es<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

fn blocking<T: Send + 'static>(f: impl FnOnce() -> R<T> + Send + 'static) -> impl std::future::Future<Output = R<T>> {
    async move { tauri::async_runtime::spawn_blocking(f).await.map_err(es)? }
}

// ---------------------------------------------------------------- listing

pub fn list_dir_sync(path: &Path) -> R<Vec<Entry>> {
    let rd = fs::read_dir(path).map_err(es)?;
    let mut out = Vec::with_capacity(256);
    for de in rd.flatten() {
        let Ok(ft) = de.file_type() else { continue };
        let Ok(md) = de.metadata() else { continue };
        out.push(make_entry(&de.path(), &md, ft.is_symlink()));
    }
    Ok(out)
}

#[tauri::command]
pub async fn list_dir(path: String) -> R<Vec<Entry>> {
    blocking(move || list_dir_sync(&fix_path(&path))).await
}

#[tauri::command]
pub async fn stat(path: String) -> R<Entry> {
    blocking(move || entry_for(&fix_path(&path)).ok_or_else(|| "Not found".to_string())).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Resolved {
    dir: String,
    select: Option<String>,
}

/// Turn whatever the user typed in the address bar into a folder (and optional file to select).
/// Supports quotes, ~, %ENV% (Windows) and $ENV (Unix), and paths to files.
#[tauri::command]
pub async fn resolve_path(input: String) -> R<Resolved> {
    blocking(move || {
        let mut s = input.trim().trim_matches('"').to_string();
        if s == "~" || s.starts_with("~/") || s.starts_with("~\\") {
            if let Some(h) = dirs::home_dir() {
                s = format!("{}{}", h.to_string_lossy(), &s[1..]);
            }
        }
        s = expand_env(&s);
        let p = fix_path(&s);
        if p.is_dir() {
            return Ok(Resolved { dir: p.to_string_lossy().into_owned(), select: None });
        }
        if p.exists() {
            let dir = p.parent().map(|d| d.to_string_lossy().into_owned()).unwrap_or_default();
            let name = p.file_name().map(|n| n.to_string_lossy().into_owned());
            return Ok(Resolved { dir, select: name });
        }
        Err(format!("Path not found: {s}"))
    })
    .await
}

fn expand_env(s: &str) -> String {
    let mut out = String::new();
    let chars: Vec<char> = s.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c == '%' {
            if let Some(end) = chars[i + 1..].iter().position(|&c| c == '%') {
                let name: String = chars[i + 1..i + 1 + end].iter().collect();
                if let Ok(v) = std::env::var(&name) {
                    out.push_str(&v);
                    i += end + 2;
                    continue;
                }
            }
        } else if c == '$' && !cfg!(windows) {
            let name: String = chars[i + 1..].iter().take_while(|c| c.is_alphanumeric() || **c == '_').collect();
            if !name.is_empty() {
                if let Ok(v) = std::env::var(&name) {
                    out.push_str(&v);
                    i += name.chars().count() + 1;
                    continue;
                }
            }
        }
        out.push(c);
        i += 1;
    }
    out
}

// ---------------------------------------------------------------- drives & places

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Drive {
    path: String,
    label: String,
    name: String,
    kind: String,
    total: u64,
    free: u64,
}

fn drive(path: String, label: String) -> Drive {
    let total = fs4::total_space(&path).unwrap_or(0);
    let free = fs4::available_space(&path).unwrap_or(0);
    let (name, kind) = volume(&path);
    Drive { path, label, name, kind: kind.into(), total, free }
}

/// GetDriveTypeW result -> the kind the UI sees.
#[cfg_attr(not(windows), allow(dead_code))]
fn kind_name(drive_type: u32) -> &'static str {
    match drive_type {
        2 => "removable",
        3 => "fixed",
        4 => "network",
        5 => "cd",
        _ => "other",
    }
}

/// Volume name ("" when none or unreadable) and kind of a drive root like `C:\`.
#[cfg(windows)]
fn volume(root: &str) -> (String, &'static str) {
    use windows::core::HSTRING;
    use windows::Win32::Storage::FileSystem::{GetDriveTypeW, GetVolumeInformationW};
    let root = HSTRING::from(root);
    let kind = kind_name(unsafe { GetDriveTypeW(&root) });
    // Skipped for network and CD drives: the volume lookup can stall on an offline share or report "no disk".
    if kind == "network" || kind == "cd" {
        return (String::new(), kind);
    }
    let mut buf = [0u16; 261];
    let name = match unsafe { GetVolumeInformationW(&root, Some(&mut buf), None, None, None, None) } {
        Ok(()) => String::from_utf16_lossy(&buf[..buf.iter().position(|&c| c == 0).unwrap_or(buf.len())]),
        Err(_) => String::new(),
    };
    (name, kind)
}

#[cfg(not(windows))]
fn volume(_root: &str) -> (String, &'static str) {
    (String::new(), "other")
}

/// Runs `probe` on every item, each on its own thread, and keeps the `Some` answers that arrive
/// within `wait` (in arrival order). Late threads finish on their own; their answers are dropped.
#[cfg_attr(not(windows), allow(dead_code))]
fn gather<I, T, F>(items: I, wait: std::time::Duration, probe: F) -> Vec<T>
where
    I: IntoIterator,
    I::Item: Send + 'static,
    T: Send + 'static,
    F: Fn(I::Item) -> Option<T> + Send + Copy + 'static,
{
    let (tx, rx) = std::sync::mpsc::channel();
    for it in items {
        let tx = tx.clone();
        std::thread::spawn(move || {
            let _ = tx.send(probe(it));
        });
    }
    drop(tx); // so the loop ends as soon as every thread has answered
    let deadline = std::time::Instant::now() + wait;
    let mut out = Vec::new();
    while let Ok(r) = rx.recv_timeout(deadline.saturating_duration_since(std::time::Instant::now())) {
        out.extend(r);
    }
    out
}

#[tauri::command]
pub async fn get_drives() -> R<Vec<Drive>> {
    blocking(|| {
        let mut out = Vec::new();
        #[cfg(windows)]
        {
            // Probe each letter on its own thread: a disconnected network drive can take seconds.
            // A letter that answers after 2 s is left out; it shows on the next drive refresh.
            out.extend(gather(b'A'..=b'Z', std::time::Duration::from_secs(2), |c| {
                let root = format!("{}:\\", c as char);
                if Path::new(&root).exists() {
                    Some(drive(root, format!("{}:", c as char)))
                } else {
                    None
                }
            }));
            out.sort_by(|a, b| a.path.cmp(&b.path));
        }
        #[cfg(not(windows))]
        {
            out.push(drive("/".into(), "/".into()));
            for base in ["/mnt", "/media"] {
                if let Ok(rd) = fs::read_dir(base) {
                    for d in rd.flatten() {
                        let p = d.path();
                        if p.is_dir() {
                            out.push(drive(p.to_string_lossy().into_owned(), d.file_name().to_string_lossy().into_owned()));
                        }
                    }
                }
            }
        }
        Ok(out)
    })
    .await
}

#[derive(Serialize)]
pub struct Place {
    key: String,
    path: String,
}

#[tauri::command]
pub fn get_places() -> Vec<Place> {
    let list: [(&str, Option<PathBuf>); 7] = [
        ("home", dirs::home_dir()),
        ("desktop", dirs::desktop_dir()),
        ("documents", dirs::document_dir()),
        ("downloads", dirs::download_dir()),
        ("pictures", dirs::picture_dir()),
        ("music", dirs::audio_dir()),
        ("videos", dirs::video_dir()),
    ];
    list.into_iter()
        .filter_map(|(k, p)| p.filter(|p| p.is_dir()).map(|p| Place { key: k.into(), path: p.to_string_lossy().into_owned() }))
        .collect()
}

#[derive(Serialize)]
pub struct Space {
    free: u64,
    total: u64,
}

#[tauri::command]
pub async fn disk_space(path: String) -> R<Space> {
    blocking(move || {
        let p = fix_path(&path);
        Ok(Space { free: fs4::available_space(&p).map_err(es)?, total: fs4::total_space(&p).map_err(es)? })
    })
    .await
}

// ---------------------------------------------------------------- preview

#[derive(Serialize)]
pub struct Preview {
    binary: bool,
    text: String,
    truncated: bool,
    size: u64,
}

#[tauri::command]
pub async fn read_preview(path: String, max: Option<usize>) -> R<Preview> {
    blocking(move || {
        let max = max.unwrap_or(128 * 1024);
        let mut f = fs::File::open(&path).map_err(es)?;
        let size = f.metadata().map_err(es)?.len();
        let mut buf = Vec::with_capacity(max.min(size as usize));
        (&mut f).take(max as u64).read_to_end(&mut buf).map_err(es)?;
        let truncated = (buf.len() as u64) < size;
        // UTF-16 LE / BE with BOM (common for Windows text files)
        if buf.len() >= 2 && (buf[0] == 0xFF && buf[1] == 0xFE || buf[0] == 0xFE && buf[1] == 0xFF) {
            let le = buf[0] == 0xFF;
            let units: Vec<u16> = buf[2..]
                .chunks_exact(2)
                .map(|c| if le { u16::from_le_bytes([c[0], c[1]]) } else { u16::from_be_bytes([c[0], c[1]]) })
                .collect();
            return Ok(Preview { binary: false, text: String::from_utf16_lossy(&units), truncated, size });
        }
        let probe = &buf[..buf.len().min(8192)];
        if probe.contains(&0) {
            return Ok(Preview { binary: true, text: String::new(), truncated, size });
        }
        let start = if buf.starts_with(&[0xEF, 0xBB, 0xBF]) { 3 } else { 0 };
        Ok(Preview { binary: false, text: String::from_utf8_lossy(&buf[start..]).into_owned(), truncated, size })
    })
    .await
}

// ---------------------------------------------------------------- create / rename

#[tauri::command]
pub async fn create_folder(parent: String, name: String) -> R<String> {
    blocking(move || {
        let p = unique_path(&fix_path(&parent), name.trim());
        fs::create_dir(&p).map_err(es)?;
        Ok(p.to_string_lossy().into_owned())
    })
    .await
}

#[tauri::command]
pub async fn create_file(parent: String, name: String) -> R<String> {
    blocking(move || {
        let p = unique_path(&fix_path(&parent), name.trim());
        fs::OpenOptions::new().write(true).create_new(true).open(&p).map_err(es)?;
        Ok(p.to_string_lossy().into_owned())
    })
    .await
}

fn validate_name(name: &str) -> R<()> {
    let n = name.trim();
    if n.is_empty() || n == "." || n == ".." {
        return Err("Invalid name".into());
    }
    if n.chars().any(|c| matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || (c as u32) < 32) {
        return Err("A name can't contain any of: \\ / : * ? \" < > |".into());
    }
    Ok(())
}

fn rename_one(path: &Path, new_name: &str) -> R<PathBuf> {
    validate_name(new_name)?;
    let parent = path.parent().ok_or("No parent folder")?;
    let target = parent.join(new_name.trim());
    let same_ignoring_case = path
        .file_name()
        .map(|n| n.to_string_lossy().to_lowercase() == new_name.trim().to_lowercase())
        .unwrap_or(false);
    if target.exists() && !same_ignoring_case {
        return Err(format!("\"{}\" already exists", new_name.trim()));
    }
    fs::rename(path, &target).map_err(es)?;
    Ok(target)
}

#[tauri::command]
pub async fn rename_path(path: String, new_name: String) -> R<String> {
    blocking(move || rename_one(Path::new(&path), &new_name).map(|p| p.to_string_lossy().into_owned())).await
}

#[derive(serde::Deserialize)]
pub struct RenamePair {
    path: String,
    name: String,
}

#[derive(serde::Serialize)]
pub struct BulkRenamed {
    errors: Vec<String>,
    /// [old path, final path] per renamed item: a name taken outside the batch gets a "(2)" name
    done: Vec<(String, String)>,
}

/// Two-phase rename so that swaps like a->b, b->a work.
#[tauri::command]
pub async fn bulk_rename(items: Vec<RenamePair>) -> R<BulkRenamed> {
    blocking(move || {
        for it in &items {
            validate_name(&it.name)?;
        }
        let mut errors = Vec::new();
        let mut done = Vec::new();
        let mut staged: Vec<(PathBuf, PathBuf, String)> = Vec::new();
        for (i, it) in items.iter().enumerate() {
            let src = PathBuf::from(&it.path);
            let Some(parent) = src.parent() else { continue };
            if src.file_name().map(|n| n.to_string_lossy() == it.name).unwrap_or(false) {
                continue; // unchanged
            }
            let tmp = parent.join(format!(".folio-rename-{}-{i}", std::process::id()));
            match fs::rename(&src, &tmp) {
                Ok(_) => staged.push((tmp, parent.join(it.name.trim()), it.path.clone())),
                Err(e) => errors.push(format!("{}: {e}", it.path)),
            }
        }
        for (tmp, dst, old) in staged {
            let final_dst = if dst.exists() {
                unique_path(dst.parent().unwrap(), &dst.file_name().unwrap().to_string_lossy())
            } else {
                dst
            };
            match fs::rename(&tmp, &final_dst) {
                Ok(()) => done.push((old, final_dst.to_string_lossy().into_owned())),
                Err(e) => errors.push(format!("{}: {e}", final_dst.to_string_lossy())),
            }
        }
        Ok(BulkRenamed { errors, done })
    })
    .await
}

// ---------------------------------------------------------------- open / shell

#[tauri::command]
pub fn open_path(path: String) -> R<()> {
    open::that_detached(&path).map_err(es)
}

#[tauri::command]
pub fn open_with(path: String) -> R<()> {
    #[cfg(windows)]
    {
        Command::new("rundll32.exe").arg("shell32.dll,OpenAs_RunDLL").arg(&path).spawn().map_err(es)?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        open::that_detached(&path).map_err(es)
    }
}

#[tauri::command]
pub fn reveal_in_system(path: String) -> R<()> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        Command::new("explorer.exe").raw_arg(format!("/select,\"{}\"", path)).spawn().map_err(es)?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let p = Path::new(&path);
        let dir = if p.is_dir() { p } else { p.parent().unwrap_or(p) };
        open::that_detached(dir).map_err(es)
    }
}

#[tauri::command]
pub fn open_terminal(path: String) -> R<()> {
    let dir = fix_path(&path);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;
        // Windows Terminal first, then PowerShell in a new console.
        if Command::new("wt.exe").arg("-d").arg(&dir).spawn().is_ok() {
            return Ok(());
        }
        Command::new("powershell.exe")
            .arg("-NoExit")
            .current_dir(&dir)
            .creation_flags(CREATE_NEW_CONSOLE)
            .spawn()
            .map_err(es)?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        for term in ["x-terminal-emulator", "gnome-terminal", "konsole", "xterm"] {
            if Command::new(term).current_dir(&dir).spawn().is_ok() {
                return Ok(());
            }
        }
        Err("No terminal found".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drive_kind_names() {
        assert_eq!(kind_name(3), "fixed");     // DRIVE_FIXED
        assert_eq!(kind_name(2), "removable"); // DRIVE_REMOVABLE
        assert_eq!(kind_name(4), "network");   // DRIVE_REMOTE
        assert_eq!(kind_name(5), "cd");        // DRIVE_CDROM
        assert_eq!(kind_name(0), "other");
        assert_eq!(kind_name(6), "other");     // DRIVE_RAMDISK
    }

    #[test]
    fn gather_drops_late_answers() {
        use std::time::{Duration, Instant};
        let t = Instant::now();
        let mut got = gather(0..4u32, Duration::from_millis(300), |i| {
            if i == 2 {
                std::thread::sleep(Duration::from_secs(3)); // a dead network drive
            }
            (i != 3).then_some(i) // 3: no such drive
        });
        got.sort();
        assert_eq!(got, vec![0, 1]);
        assert!(t.elapsed() < Duration::from_secs(2));
        // all answered in time: returns without waiting out the deadline
        let t = Instant::now();
        assert_eq!(gather(0..3u32, Duration::from_secs(5), Some).len(), 3);
        assert!(t.elapsed() < Duration::from_secs(2));
    }
}

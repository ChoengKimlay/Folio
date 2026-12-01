//! Zip compress / extract, run as background jobs (see jobs.rs).
//! Both only ever write into a brand-new, uniquely named target, so nothing existing is overwritten.

use crate::jobs::Ctx;
use crate::util::{civil_from_days, days_from_civil, unique_path};
use std::fs;
use std::io::{BufWriter, Read, Seek, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use zip::write::SimpleFileOptions;

/// Zip stores local wall-clock time (that's how Explorer and 7-Zip read it).
// shortcut: uses today's UTC offset for every date, so files from the other side of a DST change are off by 1h.
fn local_offset_secs() -> i64 {
    #[cfg(windows)]
    {
        use windows::Win32::System::Time::{GetTimeZoneInformation, TIME_ZONE_INFORMATION};
        let mut tz = TIME_ZONE_INFORMATION::default();
        let r = unsafe { GetTimeZoneInformation(&mut tz) };
        let bias = tz.Bias + if r == 2 { tz.DaylightBias } else { tz.StandardBias }; // 2 = TIME_ZONE_ID_DAYLIGHT
        -(bias as i64) * 60
    }
    #[cfg(not(windows))]
    {
        0
    }
}

fn to_zip_time(t: SystemTime) -> zip::DateTime {
    let secs = t.duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0) + local_offset_secs();
    let (y, m, d) = civil_from_days(secs.div_euclid(86_400));
    let s = secs.rem_euclid(86_400);
    zip::DateTime::from_date_and_time(y.clamp(1980, 2107) as u16, m as u8, d as u8, (s / 3600) as u8, (s % 3600 / 60) as u8, (s % 60) as u8)
        .unwrap_or_default()
}

fn from_zip_time(t: zip::DateTime) -> Option<SystemTime> {
    let days = days_from_civil(t.year() as i64, t.month() as u32, t.day() as u32);
    let secs = days * 86_400 + t.hour() as i64 * 3600 + t.minute() as i64 * 60 + t.second() as i64 - local_offset_secs();
    u64::try_from(secs).ok().map(|s| UNIX_EPOCH + Duration::from_secs(s))
}

/// Copy `r` into `w` in chunks so the job can be cancelled and report progress.
fn pump(cx: &mut Ctx, r: &mut impl Read, w: &mut impl Write) -> std::io::Result<()> {
    let mut buf = vec![0u8; 1 << 20];
    loop {
        if cx.cancelled() {
            return Err(std::io::Error::other("cancelled"));
        }
        let n = r.read(&mut buf)?;
        if n == 0 {
            return Ok(());
        }
        w.write_all(&buf[..n])?;
        cx.p.done_bytes += n as u64;
        cx.tick(false);
    }
}

fn stem_of(p: &Path) -> String {
    let md = fs::metadata(p);
    let name = if md.map(|m| m.is_dir()).unwrap_or(false) { p.file_name() } else { p.file_stem() };
    name.map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "Archive".into())
}

// ---------------------------------------------------------------- compress

/// Zip `srcs` into a new `<name>.zip` inside `dest`.
pub fn compress(cx: &mut Ctx, srcs: &[PathBuf], dest: &Path) {
    let name = if srcs.len() == 1 { stem_of(&srcs[0]) } else { dest.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "Archive".into()) };
    let zpath = unique_path(dest, &format!("{name}.zip"));
    for s in srcs {
        for e in walkdir::WalkDir::new(s).follow_links(false).into_iter().flatten() {
            cx.p.total_items += 1;
            if e.file_type().is_file() {
                cx.p.total_bytes += e.metadata().map(|m| m.len()).unwrap_or(0);
            }
        }
    }
    cx.tick(true);
    // create_new: never replace a file that appeared since unique_path checked
    let file = match fs::File::create_new(&zpath) {
        Ok(f) => f,
        Err(e) => return cx.err(&zpath, e),
    };
    let mut zw = zip::ZipWriter::new(BufWriter::new(file));
    let ok = if write_entries(cx, &mut zw, srcs, &zpath) && !cx.cancelled() {
        match zw.finish().and_then(|mut w| w.flush().map_err(zip::result::ZipError::from)) {
            Ok(()) => true,
            Err(e) => {
                cx.err(&zpath, e);
                false
            }
        }
    } else {
        drop(zw); // close the file before deleting it
        false
    };
    if !ok {
        // our own partial archive; say so if it can't go, or it would look complete
        if let Err(e) = fs::remove_file(&zpath) {
            cx.err(&zpath, e);
        }
    }
}

/// Names Windows can't hold as normal files: devices (NUL, COM1…), trailing dot / space, and
/// characters like `:` (which would write a hidden alternate data stream instead of a file).
fn reserved_component(rel: &Path) -> bool {
    rel.components().any(|c| {
        let s = c.as_os_str().to_string_lossy();
        let stem = s.split('.').next().unwrap_or("").trim_end().to_uppercase();
        let numbered = (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.chars().count() == 4
            && stem.chars().last().is_some_and(|d| d.is_ascii_digit() || matches!(d, '¹' | '²' | '³'));
        s.ends_with('.')
            || s.ends_with(' ')
            || s.chars().any(|c| matches!(c, ':' | '<' | '>' | '"' | '|' | '?' | '*') || (c as u32) < 32)
            || numbered
            || matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reserved_names() {
        assert!(reserved_component(Path::new("a/NUL")));
        assert!(reserved_component(Path::new("com1.txt")));
        assert!(reserved_component(Path::new("dir./x")));
        assert!(!reserved_component(Path::new("docs/ឯកសារ.pdf")));
        assert!(!reserved_component(Path::new("console.log")));
        assert!(!reserved_component(Path::new("COM10")));
        assert!(reserved_component(Path::new("docs/readme.txt:payload")));
        assert!(reserved_component(Path::new("COM0")));
        assert!(reserved_component(Path::new("lpt¹.log")));
        assert!(reserved_component(Path::new("conin$")));
        assert!(reserved_component(Path::new("a?b")));
    }

    #[test]
    fn zip_time_roundtrip() {
        let t = UNIX_EPOCH + Duration::from_secs(1_741_064_766); // 2025-03-04 05:06:06 UTC
        assert_eq!(from_zip_time(to_zip_time(t)), Some(t));
    }
}

fn write_entries<W: Write + Seek>(cx: &mut Ctx, zw: &mut zip::ZipWriter<W>, srcs: &[PathBuf], zpath: &Path) -> bool {
    let base_opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    for src in srcs {
        let base = src.parent().unwrap_or(src);
        for e in walkdir::WalkDir::new(src).follow_links(false).sort_by_file_name() {
            if cx.cancelled() {
                return false;
            }
            let e = match e {
                Ok(e) => e,
                Err(err) => {
                    cx.err(src, err);
                    continue;
                }
            };
            let path = e.path();
            if path == zpath {
                continue; // zipping a folder into itself
            }
            cx.p.done_items += 1;
            let Ok(rel) = path.strip_prefix(base) else { continue };
            let name = rel.components().map(|c| c.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/");
            let md = match e.metadata() {
                Ok(m) => m,
                Err(err) => {
                    cx.err(path, err);
                    continue;
                }
            };
            let opts = base_opts.last_modified_time(md.modified().map(to_zip_time).unwrap_or_default());
            if e.file_type().is_symlink() {
                cx.err(path, "links are not added to zip files");
            } else if md.is_dir() {
                if let Err(err) = zw.add_directory(format!("{name}/"), opts) {
                    cx.err(path, err);
                    return false;
                }
            } else {
                cx.p.current = path.to_string_lossy().into_owned();
                if let Err(err) = zw.start_file(name, opts.large_file(md.len() >= u32::MAX as u64)) {
                    cx.err(path, err);
                    return false;
                }
                let r = fs::File::open(path).and_then(|mut f| pump(cx, &mut f, zw));
                if let Err(err) = r {
                    if !cx.cancelled() {
                        cx.err(path, err);
                    }
                    return false; // the zip entry is half written; the archive can't be trusted
                }
            }
            cx.tick(false);
        }
    }
    true
}

// ---------------------------------------------------------------- extract

/// Extract each zip in `srcs` into its own new folder inside `dest`.
pub fn extract(cx: &mut Ctx, srcs: &[PathBuf], dest: &Path) {
    let mut archives = Vec::new();
    for s in srcs {
        match fs::File::open(s).map_err(|e| e.to_string()).and_then(|f| zip::ZipArchive::new(f).map_err(|e| e.to_string())) {
            Ok(a) => {
                cx.p.total_items += a.len() as u64;
                archives.push((s, a));
            }
            Err(e) => cx.err(s, e),
        }
    }
    for (_, a) in &mut archives {
        for i in 0..a.len() {
            cx.p.total_bytes += a.by_index_raw(i).map(|f| f.size()).unwrap_or(0);
        }
    }
    cx.tick(true);
    for (src, mut ar) in archives {
        if cx.cancelled() {
            return;
        }
        let root = unique_path(dest, &stem_of(src));
        if let Err(e) = fs::create_dir(&root) {
            cx.err(&root, e);
            continue;
        }
        extract_one(cx, src, &mut ar, &root);
        if cx.cancelled() {
            // the folder is ours: it didn't exist before this job
            if let Err(e) = fs::remove_dir_all(&root) {
                cx.err(&root, e);
            }
            return;
        }
    }
}

fn extract_one<R: Read + Seek>(cx: &mut Ctx, src: &Path, ar: &mut zip::ZipArchive<R>, root: &Path) {
    for i in 0..ar.len() {
        if cx.cancelled() {
            return;
        }
        let mut f = match ar.by_index(i) {
            Ok(f) => f,
            Err(e) => {
                cx.err(src, e);
                continue;
            }
        };
        cx.p.done_items += 1;
        // enclosed_name rejects absolute paths and `..` (zip slip)
        let Some(rel) = f.enclosed_name().filter(|r| !reserved_component(r)) else {
            cx.err(src, format!("unsafe path skipped: {}", f.name()));
            continue;
        };
        let out = root.join(rel);
        cx.p.current = out.to_string_lossy().into_owned();
        if f.is_dir() {
            if let Err(e) = fs::create_dir_all(&out) {
                cx.err(&out, e);
            }
            continue;
        }
        if let Some(p) = out.parent() {
            if let Err(e) = fs::create_dir_all(p) {
                cx.err(p, e);
                continue;
            }
        }
        let mtime = f.last_modified().and_then(from_zip_time);
        // create_new: a duplicate name inside the zip must not overwrite the first one
        let mut w = match fs::File::create_new(&out) {
            Ok(w) => w,
            Err(e) => {
                cx.err(&out, e);
                continue;
            }
        };
        match pump(cx, &mut f, &mut w) {
            Ok(()) => {
                if let Some(t) = mtime {
                    let _ = w.set_modified(t);
                }
            }
            Err(e) => {
                // truncated or failed CRC: don't leave a broken file under its real name
                drop(w);
                if !cx.cancelled() {
                    cx.err(&out, e);
                }
                if let Err(e) = fs::remove_file(&out) {
                    cx.err(&out, format!("broken file could not be removed: {e}"));
                }
            }
        }
        cx.tick(false);
    }
}

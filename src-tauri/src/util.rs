//! Shared helpers: Unicode-aware name matching (Khmer-safe), entries, unique names.

use serde::Serialize;
use std::fs::Metadata;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use unicode_normalization::UnicodeNormalization;

/// Normalize a string for matching.
/// - NFC so that differently-composed Khmer / Latin sequences compare equal
/// - drop zero-width characters (U+200B ZWSP is common in Khmer text as a word separator,
///   ZWNJ/ZWJ/BOM never matter for finding a file)
/// - lowercase (no effect on Khmer, folds Latin)
pub fn norm(s: &str) -> String {
    s.nfc()
        .filter(|c| !matches!(c, '\u{200B}' | '\u{200C}' | '\u{200D}' | '\u{FEFF}'))
        .flat_map(|c| c.to_lowercase())
        .collect()
}

pub enum Matcher {
    /// All whitespace separated terms must appear (any order)
    Terms(Vec<String>),
    /// Wildcard pattern with * and ?
    Glob(Vec<char>),
}

impl Matcher {
    pub fn new(query: &str) -> Self {
        let n = norm(query.trim());
        if n.contains('*') || n.contains('?') {
            Matcher::Glob(n.chars().collect())
        } else {
            Matcher::Terms(n.split_whitespace().map(String::from).collect())
        }
    }

    pub fn is_match(&self, name: &str) -> bool {
        let n = norm(name);
        match self {
            Matcher::Terms(t) => !t.is_empty() && t.iter().all(|x| n.contains(x.as_str())),
            Matcher::Glob(p) => {
                let s: Vec<char> = n.chars().collect();
                glob(p, &s)
            }
        }
    }
}

/// Iterative wildcard matcher (`*` = any run, `?` = one char). Whole-string match.
fn glob(p: &[char], s: &[char]) -> bool {
    let (mut pi, mut si) = (0usize, 0usize);
    let (mut star, mut mark) = (None::<usize>, 0usize);
    while si < s.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == s[si]) {
            pi += 1;
            si += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star = Some(pi);
            mark = si;
            pi += 1;
        } else if let Some(st) = star {
            pi = st + 1;
            mark += 1;
            si = mark;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub is_link: bool,
    pub hidden: bool,
    pub readonly: bool,
    pub size: u64,
    pub modified: i64,
    pub created: i64,
    pub ext: String,
}

pub fn to_ms(t: std::io::Result<SystemTime>) -> i64 {
    t.ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(windows)]
pub fn is_hidden(_name: &str, md: &Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    // FILE_ATTRIBUTE_HIDDEN (0x2) | FILE_ATTRIBUTE_SYSTEM (0x4)
    md.file_attributes() & 0x6 != 0
}

#[cfg(not(windows))]
pub fn is_hidden(name: &str, _md: &Metadata) -> bool {
    name.starts_with('.')
}

pub fn make_entry(path: &Path, md: &Metadata, is_link: bool) -> Entry {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string_lossy().into_owned());
    let mut is_dir = md.is_dir();
    if is_link {
        // Follow symlinks / junctions to know if the target is a folder
        if let Ok(t) = std::fs::metadata(path) {
            is_dir = t.is_dir();
        }
    }
    let ext = if is_dir {
        String::new()
    } else {
        path.extension()
            .map(|e| e.to_string_lossy().to_lowercase())
            .unwrap_or_default()
    };
    Entry {
        hidden: is_hidden(&name, md),
        readonly: md.permissions().readonly(),
        size: if is_dir { 0 } else { md.len() },
        modified: to_ms(md.modified()),
        created: to_ms(md.created()),
        path: path.to_string_lossy().into_owned(),
        name,
        is_dir,
        is_link,
        ext,
    }
}

pub fn entry_for(path: &Path) -> Option<Entry> {
    let lmd = std::fs::symlink_metadata(path).ok()?;
    let is_link = lmd.file_type().is_symlink();
    Some(make_entry(path, &lmd, is_link))
}

/// Return a path in `dir` for `name` that does not exist yet: "name (2).ext", "name (3).ext", ...
pub fn unique_path(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let p = Path::new(name);
    let is_dir_like = first.is_dir();
    let (stem, ext) = if is_dir_like {
        (name.to_string(), String::new())
    } else {
        (
            p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| name.to_string()),
            p.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default(),
        )
    };
    for i in 2.. {
        let cand = dir.join(format!("{stem} ({i}){ext}"));
        if !cand.exists() {
            return cand;
        }
    }
    unreachable!()
}

/// Make "C:" into "C:\" so it lists the drive root instead of the drive's current dir.
pub fn fix_path(p: &str) -> PathBuf {
    let t = p.trim().trim_matches('"');
    #[cfg(windows)]
    {
        if t.len() == 2 && t.ends_with(':') {
            return PathBuf::from(format!("{t}\\"));
        }
    }
    PathBuf::from(t)
}

/// Unix days -> (year, month, day). Howard Hinnant's civil_from_days.
pub fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

/// (year, month, day) -> Unix days. Inverse of `civil_from_days`.
pub fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let mp = (m as i64 + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d as i64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn civil_dates() {
        assert_eq!(civil_from_days(0), (1970, 1, 1));
        assert_eq!(civil_from_days(19_723), (2024, 1, 1));
        assert_eq!(civil_from_days(19_782), (2024, 2, 29));
        for d in [-1000, 0, 3652, 19_782, 25_000] {
            let (y, m, dd) = civil_from_days(d);
            assert_eq!(days_from_civil(y, m, dd), d);
        }
    }

    #[test]
    fn khmer_matching() {
        // ZWSP inside the name must not prevent a match
        let m = Matcher::new("សៀវភៅ");
        assert!(m.is_match("សៀវ\u{200B}ភៅ ខ្មែរ.pdf"));
        let m = Matcher::new("ខ្មែរ pdf");
        assert!(m.is_match("សៀវភៅ ខ្មែរ.PDF"));
        assert!(!Matcher::new("ថ្មី").is_match("សៀវភៅ ខ្មែរ.pdf"));
    }

    #[test]
    fn glob_matching() {
        assert!(Matcher::new("*.pdf").is_match("Report.PDF"));
        assert!(Matcher::new("ឯកសារ*").is_match("ឯកសារ ២០២៦.docx"));
        assert!(!Matcher::new("*.pdf").is_match("a.pdfx"));
        assert!(Matcher::new("a?c").is_match("abc"));
    }
}

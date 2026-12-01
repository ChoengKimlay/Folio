//! Windows shell integration: the native Explorer context menu and native file icons.

use base64::Engine;
use std::collections::HashMap;
use std::ffi::c_void;
use std::path::Path;
use windows::core::{Interface, HSTRING, PCSTR, PCWSTR};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, SIZE, WPARAM};
use windows::Win32::Graphics::Gdi::{
    ClientToScreen, CreateCompatibleDC, DeleteDC, DeleteObject, GetDIBits, GetObjectW, BITMAP, BITMAPINFO,
    BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP, HGDIOBJ,
};
use windows::Win32::Storage::FileSystem::{
    GetFileAttributesW, FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_NORMAL, FILE_ATTRIBUTE_OFFLINE,
    FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS, FILE_ATTRIBUTE_RECALL_ON_OPEN, FILE_ATTRIBUTE_REPARSE_POINT,
    FILE_FLAGS_AND_ATTRIBUTES, INVALID_FILE_ATTRIBUTES,
};
use windows::Win32::System::Com::{CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_APARTMENTTHREADED};
use windows::Win32::UI::Controls::{IImageList, ILD_TRANSPARENT};
use windows::Win32::UI::Shell::Common::ITEMIDLIST;
use windows::Win32::UI::Shell::{
    DefSubclassProc, ILFindLastID, IContextMenu, IContextMenu3, IShellFolder, IShellItemImageFactory,
    RemoveWindowSubclass, SHBindToParent, SHCreateItemFromParsingName, SHGetFileInfoW, SHGetImageList,
    SHParseDisplayName, SetWindowSubclass, CMF_EXPLORE, CMF_EXTENDEDVERBS, CMF_NORMAL, CMINVOKECOMMANDINFO,
    CMINVOKECOMMANDINFOEX, CMIC_MASK_PTINVOKE, SHFILEINFOW, SHGFI_SYSICONINDEX, SHGFI_USEFILEATTRIBUTES,
    SHIL_EXTRALARGE, SIIGBF_RESIZETOFIT, SIIGBF_THUMBNAILONLY,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreatePopupMenu, DestroyIcon, DestroyMenu, GetIconInfo, TrackPopupMenuEx, ICONINFO, SW_SHOWNORMAL,
    TPM_RETURNCMD, TPM_RIGHTBUTTON, WM_DRAWITEM, WM_INITMENUPOPUP, WM_MEASUREITEM, WM_MENUCHAR,
};

type R<T> = Result<T, String>;
const CMIC_MASK_UNICODE: u32 = 0x4000;

fn es<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

// ---------------------------------------------------------------- context menu

/// Show Explorer's context menu for `paths` at client position (x, y) in physical pixels.
/// Runs on the main thread: the menu needs the window's message loop.
#[tauri::command]
pub async fn shell_menu(window: tauri::WebviewWindow, paths: Vec<String>, x: i32, y: i32, extended: bool) -> R<()> {
    if paths.is_empty() {
        return Ok(());
    }
    let hwnd = window.hwnd().map_err(es)?.0 as isize; // HWND isn't Send
    let (tx, rx) = std::sync::mpsc::channel();
    window
        .run_on_main_thread(move || {
            let r = unsafe { show_menu(HWND(hwnd as *mut c_void), &paths, x, y, extended) };
            let _ = tx.send(r);
        })
        .map_err(es)?;
    tauri::async_runtime::spawn_blocking(move || rx.recv().map_err(es)?).await.map_err(es)?
}

struct Pidls(Vec<*mut ITEMIDLIST>);
impl Drop for Pidls {
    fn drop(&mut self) {
        for p in &self.0 {
            unsafe { CoTaskMemFree(Some(*p as *const c_void)) };
        }
    }
}

unsafe fn show_menu(hwnd: HWND, paths: &[String], x: i32, y: i32, extended: bool) -> R<()> {
    let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED); // already STA on the main thread; harmless
    // IShellFolder::GetUIObjectOf needs items that share one parent folder
    let first_parent = Path::new(&paths[0]).parent().map(Path::to_path_buf);
    let mut pidls = Pidls(Vec::new());
    for p in paths.iter().filter(|p| Path::new(p).parent().map(Path::to_path_buf) == first_parent) {
        let mut pidl = std::ptr::null_mut();
        SHParseDisplayName(&HSTRING::from(p.as_str()), None, &mut pidl, 0, None).map_err(es)?;
        pidls.0.push(pidl);
    }
    if pidls.0.len() < paths.len() {
        // Acting on part of the selection would surprise (think "Delete")
        return Err("Select items from one folder to show more options".into());
    }
    let folder: IShellFolder = SHBindToParent(pidls.0[0], None).map_err(es)?;
    let children: Vec<*const ITEMIDLIST> = pidls.0.iter().map(|p| ILFindLastID(*p) as *const ITEMIDLIST).collect();
    let cm: IContextMenu = folder.GetUIObjectOf(hwnd, &children, None).map_err(es)?;

    let menu = CreatePopupMenu().map_err(es)?;
    let flags = CMF_NORMAL | CMF_EXPLORE | if extended { CMF_EXTENDEDVERBS } else { 0 };
    let hr = cm.QueryContextMenu(menu, 0, 1, 0x7FFF, flags);
    if hr.is_err() {
        let _ = DestroyMenu(menu);
        return Err(es(hr.message()));
    }
    let mut pt = POINT { x, y };
    let _ = ClientToScreen(hwnd, &mut pt);

    // Owner-drawn and lazily filled submenus ("Send to", "Open with") need these messages forwarded.
    let cm3: Option<IContextMenu3> = cm.cast().ok();
    if let Some(c) = &cm3 {
        let _ = SetWindowSubclass(hwnd, Some(menu_subclass), 0xF011, c.as_raw() as usize);
    }
    let cmd = TrackPopupMenuEx(menu, (TPM_RETURNCMD | TPM_RIGHTBUTTON).0, pt.x, pt.y, hwnd, None).0;
    if cm3.is_some() {
        let _ = RemoveWindowSubclass(hwnd, Some(menu_subclass), 0xF011);
    }

    let mut result = Ok(());
    if cmd > 0 {
        let verb = (cmd - 1) as usize; // MAKEINTRESOURCE(cmd - idCmdFirst)
        let info = CMINVOKECOMMANDINFOEX {
            cbSize: std::mem::size_of::<CMINVOKECOMMANDINFOEX>() as u32,
            fMask: CMIC_MASK_UNICODE | CMIC_MASK_PTINVOKE,
            hwnd,
            lpVerb: PCSTR(verb as *const u8),
            lpVerbW: PCWSTR(verb as *const u16),
            nShow: SW_SHOWNORMAL.0,
            ptInvoke: pt,
            ..Default::default()
        };
        result = cm.InvokeCommand(&info as *const _ as *const CMINVOKECOMMANDINFO).map_err(es);
    }
    let _ = DestroyMenu(menu);
    result
}

unsafe extern "system" fn menu_subclass(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM, _id: usize, data: usize) -> LRESULT {
    if matches!(msg, WM_INITMENUPOPUP | WM_DRAWITEM | WM_MEASUREITEM | WM_MENUCHAR) {
        if let Some(cm3) = IContextMenu3::from_raw_borrowed(&(data as *mut c_void)) {
            let mut res = LRESULT(0);
            if cm3.HandleMenuMsg2(msg, wp, lp, Some(&mut res)).is_ok() {
                return res;
            }
        }
    }
    DefSubclassProc(hwnd, msg, wp, lp)
}

// ---------------------------------------------------------------- icons

/// Native icons as PNG data URLs. A key is either ".ext" (icon for that file type)
/// or a full path (files with their own icon, like .exe and .lnk).
#[tauri::command]
pub async fn file_icons(keys: Vec<String>) -> R<HashMap<String, String>> {
    tauri::async_runtime::spawn_blocking(move || {
        let com = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        let mut out = HashMap::new();
        if let Ok(list) = unsafe { SHGetImageList::<IImageList>(SHIL_EXTRALARGE as i32) } {
            for k in keys {
                if let Some(png) = unsafe { icon_png(&list, &k) } {
                    let url = format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(png));
                    out.insert(k, url);
                }
            }
        }
        if com.is_ok() {
            unsafe { CoUninitialize() };
        }
        Ok(out)
    })
    .await
    .map_err(es)?
}

unsafe fn icon_png(list: &IImageList, key: &str) -> Option<Vec<u8>> {
    let mut sfi = SHFILEINFOW::default();
    let (name, attrs, flags) = if key.starts_with('.') {
        (format!("x{key}"), FILE_ATTRIBUTE_NORMAL, SHGFI_SYSICONINDEX | SHGFI_USEFILEATTRIBUTES)
    } else {
        (key.to_string(), FILE_FLAGS_AND_ATTRIBUTES(0), SHGFI_SYSICONINDEX)
    };
    let ok = SHGetFileInfoW(&HSTRING::from(name), attrs, Some(&mut sfi), std::mem::size_of::<SHFILEINFOW>() as u32, flags);
    if ok == 0 {
        return None;
    }
    let icon = list.GetIcon(sfi.iIcon, ILD_TRANSPARENT.0).ok()?;
    let rgba = icon_rgba(icon);
    let _ = DestroyIcon(icon);
    let (w, h, px) = rgba?;
    let mut png = Vec::new();
    let mut enc = png::Encoder::new(&mut png, w, h);
    enc.set_color(png::ColorType::Rgba);
    enc.set_depth(png::BitDepth::Eight);
    enc.write_header().ok()?.write_image_data(&px).ok()?;
    Some(png)
}

unsafe fn bitmap_bits(dc: windows::Win32::Graphics::Gdi::HDC, bmp: HBITMAP, w: i32, h: i32) -> Option<Vec<u8>> {
    let mut bmi = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: w,
            biHeight: -h, // top-down
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };
    let mut buf = vec![0u8; (w * h * 4) as usize];
    let n = GetDIBits(dc, bmp, 0, h as u32, Some(buf.as_mut_ptr() as *mut c_void), &mut bmi, DIB_RGB_COLORS);
    (n == h).then_some(buf)
}

/// HICON -> (width, height, RGBA pixels)
unsafe fn icon_rgba(icon: windows::Win32::UI::WindowsAndMessaging::HICON) -> Option<(u32, u32, Vec<u8>)> {
    let mut ii = ICONINFO::default();
    GetIconInfo(icon, &mut ii).ok()?;
    let free = |ii: &ICONINFO| {
        let _ = DeleteObject(HGDIOBJ(ii.hbmColor.0));
        let _ = DeleteObject(HGDIOBJ(ii.hbmMask.0));
    };
    if ii.hbmColor.is_invalid() {
        free(&ii);
        return None; // monochrome icon
    }
    let mut bm = BITMAP::default();
    GetObjectW(HGDIOBJ(ii.hbmColor.0), std::mem::size_of::<BITMAP>() as i32, Some(&mut bm as *mut _ as *mut c_void));
    let (w, h) = (bm.bmWidth, bm.bmHeight);
    let dc = CreateCompatibleDC(None);
    let mut px = if w > 0 && h > 0 { bitmap_bits(dc, ii.hbmColor, w, h) } else { None };
    if let Some(px) = px.as_mut() {
        // Old icons have no alpha channel: take transparency from the mask
        if px.chunks_exact(4).all(|p| p[3] == 0) {
            if let Some(mask) = bitmap_bits(dc, ii.hbmMask, w, h) {
                for (p, m) in px.chunks_exact_mut(4).zip(mask.chunks_exact(4)) {
                    p[3] = if m[0] == 0 { 255 } else { 0 };
                }
            }
        }
        for p in px.chunks_exact_mut(4) {
            p.swap(0, 2); // BGRA -> RGBA
        }
    }
    let _ = DeleteDC(dc);
    free(&ii);
    px.map(|px| (w as u32, h as u32, px))
}

// ---------------------------------------------------------------- thumbnails

/// Shell thumbnails as PNG data URLs, keyed by path. Folders get Windows' folder-with-contents
/// picture; files without a real thumbnail are left out (the UI keeps their type icon).
/// "" marks a path skipped because reading it could download it: the UI must not read it either.
#[tauri::command]
pub async fn thumbnails(paths: Vec<String>, size: u32) -> R<HashMap<String, String>> {
    tauri::async_runtime::spawn_blocking(move || {
        let com = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        let mut out = HashMap::new();
        for p in paths {
            let attrs = unsafe { GetFileAttributesW(&HSTRING::from(p.as_str())) };
            if attrs == INVALID_FILE_ATTRIBUTES {
                continue;
            }
            if may_download(attrs) {
                out.insert(p, String::new());
                continue;
            }
            if let Some(png) = unsafe { thumb_png(&p, size, attrs & FILE_ATTRIBUTE_DIRECTORY.0 != 0) } {
                let url = format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(png));
                out.insert(p, url);
            }
        }
        if com.is_ok() {
            unsafe { CoUninitialize() };
        }
        Ok(out)
    })
    .await
    .map_err(es)?
}

/// Asking for a thumbnail must never download a file. Cloud placeholders carry RECALL_* / OFFLINE.
/// A folder preview reads the folder's children, which we can't see from here when the folder is a
/// reparse point (cloud sync root, junction, symlink), so those get no preview at all.
fn may_download(attrs: u32) -> bool {
    let cloud = FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS.0 | FILE_ATTRIBUTE_RECALL_ON_OPEN.0 | FILE_ATTRIBUTE_OFFLINE.0;
    let linked_dir = FILE_ATTRIBUTE_DIRECTORY.0 | FILE_ATTRIBUTE_REPARSE_POINT.0;
    attrs & cloud != 0 || attrs & linked_dir == linked_dir
}

unsafe fn thumb_png(path: &str, size: u32, is_dir: bool) -> Option<Vec<u8>> {
    // RESIZETOFIT: scaled down to fit `side`, so a big cached thumbnail can't make a huge data URL
    let flags = if is_dir { SIIGBF_RESIZETOFIT } else { SIIGBF_RESIZETOFIT | SIIGBF_THUMBNAILONLY };
    let factory: IShellItemImageFactory = SHCreateItemFromParsingName(&HSTRING::from(path), None).ok()?;
    let side = size.min(1024) as i32;
    let bmp = factory.GetImage(SIZE { cx: side, cy: side }, flags).ok()?;
    let mut bm = BITMAP::default();
    GetObjectW(HGDIOBJ(bmp.0), std::mem::size_of::<BITMAP>() as i32, Some(&mut bm as *mut _ as *mut c_void));
    let (w, h) = (bm.bmWidth, bm.bmHeight.abs());
    let dc = CreateCompatibleDC(None);
    // a handler that ignores the size anyway: skip it rather than ship megabytes
    let fits = w > 0 && h > 0 && w <= side * 2 && h <= side * 2;
    let px = if fits { bitmap_bits(dc, bmp, w, h) } else { None };
    let _ = DeleteDC(dc);
    let _ = DeleteObject(HGDIOBJ(bmp.0));
    let mut px = px?;
    // Bitmaps without an alpha channel come back all-zero alpha: they are opaque
    if px.chunks_exact(4).all(|p| p[3] == 0) {
        for p in px.chunks_exact_mut(4) {
            p[3] = 255;
        }
    }
    unpremultiply_bgra(&mut px);
    let mut png = Vec::new();
    let mut enc = png::Encoder::new(&mut png, w as u32, h as u32);
    enc.set_color(png::ColorType::Rgba);
    enc.set_depth(png::BitDepth::Eight);
    enc.set_compression(png::Compression::Fast);
    enc.write_header().ok()?.write_image_data(&px).ok()?;
    Some(png)
}

/// Premultiplied BGRA (what the shell hands out) -> straight RGBA, in place.
/// Without this, half-transparent edges come out with dark fringes.
fn unpremultiply_bgra(px: &mut [u8]) {
    for p in px.chunks_exact_mut(4) {
        p.swap(0, 2);
        let a = p[3] as u32;
        if a != 0 && a != 255 {
            for c in &mut p[..3] {
                *c = ((*c as u32 * 255 + a / 2) / a).min(255) as u8;
            }
        }
    }
}

// ---------------------------------------------------------------- shortcuts

/// "Paste as shortcut": create a .lnk in `dir` for each target. Never replaces an existing file.
#[tauri::command]
pub async fn create_shortcuts(targets: Vec<String>, dir: String) -> R<Vec<String>> {
    use windows::Win32::System::Com::{CoCreateInstance, IPersistFile, CLSCTX_INPROC_SERVER};
    use windows::Win32::UI::Shell::{IShellLinkW, ShellLink};
    tauri::async_runtime::spawn_blocking(move || {
        let com = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        let dir = crate::util::fix_path(&dir);
        let mut made = Vec::new();
        let mut errors = Vec::new();
        for t in &targets {
            let p = Path::new(t);
            // a drive root (C:\) has no file name: use "C" so the shortcut still lands in `dir`
            let name = p.file_stem().or(p.file_name()).map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| t.trim_end_matches(['\\', '/', ':']).to_string());
            let name: String = name.chars().filter(|c| !matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|')).collect();
            // reserve the name first so nothing that appears meanwhile gets overwritten by Save
            let lnk = crate::util::unique_path(&dir, &format!("{name} - Shortcut.lnk"));
            if let Err(e) = std::fs::OpenOptions::new().write(true).create_new(true).open(&lnk) {
                errors.push(format!("{t}: {e}"));
                continue;
            }
            let r: windows::core::Result<()> = unsafe {
                (|| {
                    let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
                    link.SetPath(&HSTRING::from(t.as_str()))?;
                    if let Some(parent) = p.parent() {
                        link.SetWorkingDirectory(&HSTRING::from(parent.as_os_str()))?;
                    }
                    link.cast::<IPersistFile>()?.Save(&HSTRING::from(lnk.as_os_str()), true)
                })()
            };
            match r {
                Ok(()) => made.push(lnk.to_string_lossy().into_owned()),
                Err(e) => {
                    let _ = std::fs::remove_file(&lnk); // our empty placeholder
                    errors.push(format!("{t}: {e}"));
                }
            }
        }
        if com.is_ok() {
            unsafe { CoUninitialize() };
        }
        if made.is_empty() && !errors.is_empty() {
            return Err(errors.join("\n"));
        }
        Ok(made)
    })
    .await
    .map_err(es)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bgra_premultiplied_to_rgba() {
        // half-transparent pure blue, premultiplied BGRA
        let mut px = vec![128u8, 0, 0, 128];
        unpremultiply_bgra(&mut px);
        assert_eq!(px, vec![0, 0, 255, 128]);
        // fully transparent stays zero, no divide by zero
        let mut z = vec![0u8, 0, 0, 0];
        unpremultiply_bgra(&mut z);
        assert_eq!(z, vec![0, 0, 0, 0]);
    }

    #[test]
    fn placeholders_and_linked_folders_are_skipped() {
        let (dir, rp) = (FILE_ATTRIBUTE_DIRECTORY.0, FILE_ATTRIBUTE_REPARSE_POINT.0);
        assert!(!may_download(FILE_ATTRIBUTE_NORMAL.0));
        assert!(!may_download(dir));
        assert!(!may_download(rp)); // hydrated cloud file: still a reparse point, thumbnail is fine
        assert!(may_download(dir | rp)); // sync root, junction, symlinked folder
        assert!(may_download(rp | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS.0));
        assert!(may_download(FILE_ATTRIBUTE_RECALL_ON_OPEN.0));
        assert!(may_download(FILE_ATTRIBUTE_OFFLINE.0));
    }
}

//! Windows shell integration: the native Explorer context menu and native file icons.

use base64::Engine;
use serde::Serialize;
use std::collections::HashMap;
use std::ffi::c_void;
use std::path::Path;
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, SendError, Sender, TryRecvError};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use windows::core::{w, Interface, HSTRING, PCSTR, PCWSTR, PSTR, PWSTR};
use windows::Win32::Foundation::{HMODULE, HWND, LPARAM, LRESULT, POINT, SIZE, WPARAM};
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
use windows::Win32::System::LibraryLoader::{GetModuleHandleExW, GET_MODULE_HANDLE_EX_FLAG_PIN};
use windows::Win32::UI::Controls::{IImageList, ILD_TRANSPARENT};
use windows::Win32::UI::Shell::Common::ITEMIDLIST;
use windows::Win32::UI::Shell::{
    DefSubclassProc, ILFindLastID, IContextMenu, IContextMenu2, IContextMenu3, IShellFolder, IShellItemImageFactory,
    RemoveWindowSubclass, SHBindToParent, SHCreateItemFromParsingName, SHGetDesktopFolder, SHGetFileInfoW,
    SHGetImageList, SHParseDisplayName, SetWindowSubclass, CMF_EXPLORE, CMF_EXTENDEDVERBS, CMF_NORMAL,
    CMINVOKECOMMANDINFO, CMINVOKECOMMANDINFOEX, CMIC_MASK_PTINVOKE, GCS_VERBA, GCS_VERBW, SHFILEINFOW, SHGFI_SYSICONINDEX, SHGFI_USEFILEATTRIBUTES,
    SHIL_EXTRALARGE, SHIL_JUMBO, SIIGBF_RESIZETOFIT, SIIGBF_THUMBNAILONLY,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreatePopupMenu, CreateWindowExW, DestroyIcon, DestroyMenu, DestroyWindow, DispatchMessageW, GetIconInfo,
    GetMenuInfo, GetMenuItemCount, GetMenuItemInfoW, GetMessageW, PeekMessageW, PostMessageW,
    TrackPopupMenuEx, TranslateMessage, HMENU, ICONINFO, MENUINFO, MENUITEMINFOW, MFS_DISABLED, MFT_SEPARATOR,
    MIIM_BITMAP, MIIM_CHECKMARKS, MIIM_FTYPE, MIIM_ID, MIIM_STATE, MIIM_STRING, MIIM_SUBMENU, MIM_STYLE,
    HWND_MESSAGE, MNS_CHECKORBMP, MSG, PM_REMOVE, SW_SHOWNORMAL, TPM_RETURNCMD, TPM_RIGHTBUTTON, WM_APP, WM_DRAWITEM,
    WM_INITMENUPOPUP, WM_MEASUREITEM, WM_MENUCHAR, WS_OVERLAPPED,
};

type R<T> = Result<T, String>;
const CMIC_MASK_UNICODE: u32 = 0x4000;

fn es<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

// ---------------------------------------------------------------- context menu

/// Show Explorer's context menu for `paths` at client position (x, y) in physical pixels;
/// `background`: the menu for empty space in the folder `paths[0]`.
/// Runs on the main thread: the menu needs the window's message loop.
#[tauri::command]
pub async fn shell_menu(window: tauri::WebviewWindow, paths: Vec<String>, x: i32, y: i32, extended: bool, background: bool) -> R<()> {
    if paths.is_empty() {
        return Ok(());
    }
    let hwnd = window.hwnd().map_err(es)?.0 as isize; // HWND isn't Send
    let (tx, rx) = std::sync::mpsc::channel();
    window
        .run_on_main_thread(move || {
            let r = unsafe { show_menu(HWND(hwnd as *mut c_void), &paths, x, y, extended, background) };
            let _ = tx.send(r);
        })
        .map_err(es)?;
    tauri::async_runtime::spawn_blocking(move || rx.recv().map_err(es)?).await.map_err(es)?
}

/// Drag `paths` out of Folio into another app (Telegram, a browser, the desktop) with the shell's own
/// data object, as Explorer does. Copy only: a "move" drop would let the target remove the source files.
/// Runs the modal OLE drag loop on the main thread and returns once the drop (or cancel) is done.
#[tauri::command]
pub async fn drag_out(window: tauri::WebviewWindow, paths: Vec<String>) -> R<()> {
    if paths.is_empty() {
        return Ok(());
    }
    let hwnd = window.hwnd().map_err(es)?.0 as isize; // HWND isn't Send
    let (tx, rx) = std::sync::mpsc::channel();
    window
        .run_on_main_thread(move || {
            let r = unsafe { drag_files(HWND(hwnd as *mut c_void), &paths) };
            let _ = tx.send(r);
        })
        .map_err(es)?;
    tauri::async_runtime::spawn_blocking(move || rx.recv().map_err(es)?).await.map_err(es)?
}

unsafe fn drag_files(hwnd: HWND, paths: &[String]) -> R<()> {
    use windows::Win32::System::Com::IDataObject;
    use windows::Win32::System::Ole::DROPEFFECT_COPY;
    use windows::Win32::UI::Shell::{SHCreateShellItemArrayFromIDLists, SHDoDragDrop, BHID_DataObject};
    let mut pidls = Pidls(Vec::new());
    for p in paths {
        let mut pidl = std::ptr::null_mut();
        SHParseDisplayName(&HSTRING::from(p.as_str()), None, &mut pidl, 0, None).map_err(es)?;
        pidls.0.push(pidl);
    }
    let ids: Vec<*const ITEMIDLIST> = pidls.0.iter().map(|p| *p as *const ITEMIDLIST).collect();
    let data: IDataObject = SHCreateShellItemArrayFromIDLists(&ids).map_err(es)?.BindToHandler(None, &BHID_DataObject).map_err(es)?;
    // no drop source of our own: the shell supplies the standard one (Esc cancels, drag images)
    // a cancelled drag (DRAGDROP_S_CANCEL) is still Ok here
    SHDoDragDrop(Some(hwnd), &data, None, DROPEFFECT_COPY).map_err(es)?;
    Ok(())
}

struct Pidls(Vec<*mut ITEMIDLIST>);
impl Drop for Pidls {
    fn drop(&mut self) {
        for p in &self.0 {
            unsafe { CoTaskMemFree(Some(*p as *const c_void)) };
        }
    }
}

/// The shell's IContextMenu for `paths`, which must share one folder, or with `background` for
/// empty space in the folder `paths[0]` (via CreateViewObject, as Explorer's folder view does).
unsafe fn context_menu(hwnd: HWND, paths: &[String], background: bool) -> R<IContextMenu> {
    // IShellFolder::GetUIObjectOf needs items that share one parent folder
    let first_parent = paths.first().and_then(|p| Path::new(p).parent()).map(Path::to_path_buf);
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
    let Some(&first) = pidls.0.first() else { return Err("Nothing selected".into()) };
    if background {
        let folder: IShellFolder = SHGetDesktopFolder().map_err(es)?.BindToObject(first, None).map_err(es)?;
        return folder.CreateViewObject(hwnd).map_err(es);
    }
    let folder: IShellFolder = SHBindToParent(first, None).map_err(es)?;
    let children: Vec<*const ITEMIDLIST> = pidls.0.iter().map(|p| ILFindLastID(*p) as *const ITEMIDLIST).collect();
    folder.GetUIObjectOf(hwnd, &children, None).map_err(es)
}

unsafe fn show_menu(hwnd: HWND, paths: &[String], x: i32, y: i32, extended: bool, background: bool) -> R<()> {
    let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED); // already STA on the main thread; harmless
    let cm = context_menu(hwnd, paths, background)?;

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

// ---------------------------------------------------------------- inline shell items
//
// Folio's own context menu lists the shell's items as data. One STA worker thread owns every listed
// IContextMenu until Folio's menu closes, so an item can be invoked by id later. Commands never make
// the main thread wait on the worker: InvokeCommand deadlocks unless the owner window's thread pumps.

#[derive(Serialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ShellItem {
    id: u32,
    label: String,
    verb: Option<String>,
    /// PNG data URL
    icon: Option<String>,
    sep: bool,
    items: Vec<ShellItem>,
    /// placeholders ("Searching for devices..."): never shown, so never sent
    #[serde(skip)]
    disabled: bool,
    #[serde(skip)]
    sub: bool,
    /// MNS_CHECKORBMP on the submenu before its init: only "Send to" has it on Windows 11
    #[serde(skip)]
    send_to_style: bool,
}

#[derive(Serialize)]
pub struct ShellMenu {
    token: u64,
    items: Vec<ShellItem>,
    /// debug builds: menus still open (not closed) when this one was listed; 0 when every close arrived
    #[cfg(debug_assertions)]
    held: usize,
}

/// Shell verbs never shown inline: they bypass Folio's own Recycle Bin, conflict and rename flows,
/// or duplicate its items. "Send to" has no verb and is caught in `prune`. All stay in "More options".
/// Policy: deny Windows / known-handler verbs that delete, move, rename, overwrite, create, or change
/// content or permissions in one click; verbless and third-party items stay, as in Explorer's own menu.
const BLOCKED_VERBS: &[&str] = &[
    "open", "cut", "copy", "paste", "pastelink", "delete", "rename", "link", "new", "newfolder", "newlink", "copyto",
    "moveto", "format",
    "rotate90", "rotate270", // rewrite the image in place
    "WinRAR_Add", "WinRAR_EmailArc", // create or update "<name>.rar" without asking
    // "Give access to": the sharing handler's own verb on the submenu (no leaf shares its id), so the
    // submenu goes whole; its children ("Remove access") have no verb
    "Windows.Share",
    // another file manager's "Open in" / "here": the owner asked for them gone from Folio's menu
    "OpenInFilePilot", "FilePilotHere",
];

fn blocked(verb: &str) -> bool {
    BLOCKED_VERBS.iter().any(|b| b.eq_ignore_ascii_case(verb))
}

/// "Se&nd to\tCtrl+N" -> "Send to": drop '&' mnemonics ('&&' is a literal '&') and the shortcut text.
fn clean(s: &str) -> String {
    let s = s.split('\t').next().unwrap_or("");
    let mut out = String::new();
    let mut it = s.chars().peekable();
    while let Some(c) = it.next() {
        if c != '&' {
            out.push(c);
        } else if it.next_if_eq(&'&').is_some() {
            out.push('&');
        }
    }
    out
}

/// What Folio shows of a shell menu: no placeholders or text-less (owner-drawn) items, no blocked
/// verbs, no "Send to" or "New", no empty submenus, no stray separators.
fn prune(items: Vec<ShellItem>) -> Vec<ShellItem> {
    let is_blocked = |it: &ShellItem| it.verb.as_deref().is_some_and(blocked);
    let mut out: Vec<ShellItem> = Vec::new();
    for mut it in items {
        if it.sep {
            if out.last().is_some_and(|l| !l.sep) {
                out.push(it);
            }
            continue;
        }
        // a leaf outside the id range given to QueryContextMenu can't be invoked by id
        let stray = !it.sub && !(FIRST..=LAST).contains(&it.id);
        if it.disabled || it.label.is_empty() || stray || is_blocked(&it) {
            continue;
        }
        if it.sub {
            // "Send to": its menu style, or failing that (the style is undocumented) nothing in it has a verb.
            // Dropping a harmless verbless submenu too is fine: "More options" still has it.
            let send_to = it.send_to_style || (it.verb.is_none() && it.items.iter().all(|c| c.verb.is_none()));
            // "New" (and anything else holding a blocked verb) goes whole
            if send_to || it.items.iter().any(is_blocked) {
                continue;
            }
            it.items = prune(std::mem::take(&mut it.items));
            if it.items.is_empty() {
                continue;
            }
        }
        out.push(it);
    }
    if out.last().is_some_and(|l| l.sep) {
        out.pop();
    }
    out
}

/// Item menus already have Folio's own Properties: drop the shell's top-level one.
fn without_properties(mut items: Vec<ShellItem>) -> Vec<ShellItem> {
    items.retain(|i| !i.verb.as_deref().is_some_and(|v| v.eq_ignore_ascii_case("properties")));
    items
}

/// Ids the UI may invoke: the leaves that survived `prune`. The worker refuses any other id.
fn leaf_ids(items: &[ShellItem], out: &mut Vec<u32>) {
    for it in items {
        if it.sub {
            leaf_ids(&it.items, out);
        } else if !it.sep {
            out.push(it.id);
        }
    }
}

const FIRST: u32 = 1;
const LAST: u32 = 0x7FFF;
const WM_WAKE: u32 = WM_APP + 1;
/// Building one listing for longer than this means a shell extension hung the worker. Time spent
/// queued (behind a cold listing, or an invoke waiting on its dialog) doesn't count.
const LIST_TIMEOUT: Duration = Duration::from_secs(5);
/// Async submenu fillers ("Send to", "Include in library") post back to the thread: pump this long
const PUMP: Duration = Duration::from_millis(300);
/// Menus kept alive at once, open or kept for reuse; a new listing evicts the oldest
const MAX_HELD: usize = 4;
/// A closed menu is served again for a right-click on the same items within this time
const KEEP: Duration = Duration::from_secs(30);
/// An invoke that waited longer than this (a worker that hung and came back) is refused
const STALE_INVOKE: Duration = Duration::from_secs(8);
/// A listing waits at most this long in all, queue included
const WAIT_CAP: Duration = Duration::from_secs(30);
const EXPIRED: &str = "This menu has expired";
const UNAVAILABLE: &str = "This item isn't available here";
const SUPERSEDED: &str = "A newer menu replaced this one";

/// Process-wide, so a token from an abandoned worker can never name a menu of its successor
static NEXT_TOKEN: AtomicU64 = AtomicU64::new(1);

enum Req {
    List { paths: Vec<String>, background: bool, reply: Sender<R<ShellMenu>> },
    Invoke { token: u64, id: u32, owner: isize, at: Instant, reply: Sender<R<()>> },
    Close { token: u64 },
}

struct Worker {
    tx: Sender<Req>,
    /// its hidden window: a posted WM_WAKE makes the worker read the channel
    hwnd: isize,
    /// ms since the epoch when the listing being built started; 0 while not building one
    busy: Arc<AtomicU64>,
}

static WORKER: Mutex<Option<Worker>> = Mutex::new(None);

/// Monotonic ms since the first call, never 0 (0 means "not building")
fn now_ms() -> u64 {
    static START: OnceLock<Instant> = OnceLock::new();
    START.get_or_init(Instant::now).elapsed().as_millis() as u64 + 1
}

impl Worker {
    fn start() -> R<Worker> {
        let (tx, rx) = channel();
        let (ready_tx, ready_rx) = channel();
        let busy = Arc::new(AtomicU64::new(0));
        let b = busy.clone();
        std::thread::Builder::new()
            .name("shell-menu".into())
            .spawn(move || unsafe { worker_main(rx, ready_tx, b) })
            .map_err(es)?;
        let hwnd = ready_rx.recv().map_err(es)??;
        Ok(Worker { tx, hwnd, busy })
    }
}

fn wake(hwnd: isize) {
    let _ = unsafe { PostMessageW(Some(HWND(hwnd as *mut c_void)), WM_WAKE, WPARAM(0), LPARAM(0)) };
}

/// Queue a request; `start` starts a worker when none is running. Returns the worker's window and
/// busy clock. A worker that ended (a stray WM_QUIT) is replaced once.
fn send(mut req: Req, start: bool) -> R<(isize, Arc<AtomicU64>)> {
    let mut w = WORKER.lock().map_err(es)?;
    for _ in 0..2 {
        if w.is_none() && start {
            *w = Some(Worker::start()?);
        }
        let Some(wk) = w.as_ref() else { return Err(EXPIRED.into()) };
        match wk.tx.send(req) {
            Ok(()) => {
                wake(wk.hwnd);
                return Ok((wk.hwnd, wk.busy.clone()));
            }
            Err(e) => {
                req = e.0;
                *w = None;
            }
        }
    }
    Err(EXPIRED.into())
}

/// A shell extension hung the worker: forget it, so the next listing starts a fresh one. If the stuck
/// thread ever returns, it finds its channel closed and cleans up; until then it is leaked.
/// Only the worker that hung: a late timeout must not drop its successor.
fn abandon(hwnd: isize) {
    if let Ok(mut w) = WORKER.lock() {
        if w.as_ref().is_some_and(|wk| wk.hwnd == hwnd) {
            if let Some(Worker { tx, hwnd, .. }) = w.take() {
                drop(tx);
                wake(hwnd);
            }
        }
    }
}

struct Held {
    token: u64,
    cm: IContextMenu,
    menu: HMENU,
    ids: Vec<u32>,
    paths: Vec<String>,
    background: bool,
    items: Vec<ShellItem>,
    /// when Folio's menu closed; kept KEEP for reuse unless an item ran
    closed: Option<Instant>,
    /// when its items were read: reuse never serves items older than KEEP
    listed: Instant,
    used: bool,
}

impl Drop for Held {
    fn drop(&mut self) {
        unsafe {
            let _ = DestroyMenu(self.menu);
        }
    }
}

unsafe fn worker_main(rx: Receiver<Req>, ready: Sender<R<isize>>, busy: Arc<AtomicU64>) {
    let com = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
    // Message-only, never shown: owner of the shell objects and target of WM_WAKE
    let hwnd = match CreateWindowExW(Default::default(), w!("STATIC"), w!("folio-shell-menu"), WS_OVERLAPPED, 0, 0, 0, 0, Some(HWND_MESSAGE), None, None, None) {
        Ok(h) => h,
        Err(e) => {
            let _ = ready.send(Err(es(e)));
            if com.is_ok() {
                CoUninitialize();
            }
            return;
        }
    };
    let _ = ready.send(Ok(hwnd.0 as isize));
    let mut held: Vec<Held> = Vec::new();
    let mut msg = MSG::default();
    'run: while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
        // WM_APP+1 may also be a shell extension's own message to its window on this thread
        if msg.message != WM_WAKE || msg.hwnd != hwnd {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
            continue;
        }
        // Read until empty: wakes get swallowed by the submenu pump and by modal loops inside InvokeCommand
        loop {
            let mut batch = Vec::new();
            loop {
                match rx.try_recv() {
                    Ok(r) => batch.push(r),
                    Err(TryRecvError::Empty) => break,
                    Err(TryRecvError::Disconnected) => break 'run,
                }
            }
            if batch.is_empty() {
                break;
            }
            // Only the newest listing is built: a menu replaced before it loaded is never seen
            let newest = batch.iter().rposition(|r| matches!(r, Req::List { .. }));
            for (i, req) in batch.into_iter().enumerate() {
                match req {
                    Req::List { reply, .. } if Some(i) != newest => {
                        let _ = reply.send(Err(SUPERSEDED.into()));
                    }
                    Req::List { paths, background, reply } => {
                        busy.store(now_ms(), Ordering::SeqCst);
                        let r = take_listing(&mut held, hwnd, paths, background);
                        busy.store(0, Ordering::SeqCst);
                        // the waiter gave up (WAIT_CAP): nobody will close this menu, so drop it now
                        if let Err(SendError(Ok(m))) = reply.send(r) {
                            held.retain(|h| h.token != m.token);
                        }
                    }
                    Req::Invoke { token, id, owner, at, reply } => {
                        let r = match held.iter_mut().find(|h| h.token == token && h.closed.is_none()) {
                            _ if at.elapsed() > STALE_INVOKE => Err(EXPIRED.into()),
                            Some(h) if h.ids.contains(&id) => {
                                h.used = true;
                                invoke(&h.cm, id, HWND(owner as *mut c_void))
                            }
                            Some(_) => Err(UNAVAILABLE.into()),
                            None => Err(EXPIRED.into()),
                        };
                        let _ = reply.send(r);
                    }
                    Req::Close { token } => {
                        if let Some(i) = held.iter().position(|h| h.token == token) {
                            // a menu an item ran from is not reused: some handlers are one-shot
                            if held[i].used {
                                held.remove(i);
                            } else {
                                held[i].closed = Some(Instant::now());
                            }
                        }
                    }
                }
            }
        }
    }
    held.clear(); // menus and COM objects go before COM does
    let _ = DestroyWindow(hwnd);
    if com.is_ok() {
        CoUninitialize();
    }
}

/// A listing for `paths`: the kept menu of a recent right-click on the same items, or a new one.
unsafe fn take_listing(held: &mut Vec<Held>, hwnd: HWND, paths: Vec<String>, background: bool) -> R<ShellMenu> {
    held.retain(|h| h.closed.is_none() || h.listed.elapsed() < KEEP);
    #[cfg(debug_assertions)]
    let open = held.iter().filter(|h| h.closed.is_none()).count();
    let token = NEXT_TOKEN.fetch_add(1, Ordering::SeqCst);
    let reuse = held.iter_mut().find(|h| h.closed.is_some() && h.background == background && h.paths == paths);
    let items = match reuse {
        Some(h) => {
            h.token = token;
            h.closed = None;
            h.items.clone()
        }
        None => {
            let (cm, menu, items) = list(hwnd, &paths, background)?;
            pin_work_folders();
            let mut ids = Vec::new();
            leaf_ids(&items, &mut ids);
            if held.len() >= MAX_HELD {
                // the one closed longest ago; with none closed, the oldest open one
                let i = (0..held.len()).filter(|&i| held[i].closed.is_some()).min_by_key(|&i| held[i].closed).unwrap_or(0);
                held.remove(i);
            }
            held.push(Held { token, cm, menu, ids, paths, background, items: items.clone(), closed: None, listed: Instant::now(), used: false });
            items
        }
    };
    Ok(ShellMenu {
        token,
        items,
        #[cfg(debug_assertions)]
        held: open,
    })
}

/// Windows' Work Folders handler leaves a thread behind on every QueryContextMenu. Keep its DLL
/// loaded for good, so those threads can never run unloaded code. No-op while it isn't loaded.
unsafe fn pin_work_folders() {
    static PINNED: AtomicBool = AtomicBool::new(false);
    if PINNED.load(Ordering::Relaxed) {
        return;
    }
    let mut m = HMODULE::default();
    if GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_PIN, w!("WorkFoldersShell.dll"), &mut m).is_ok() {
        PINNED.store(true, Ordering::Relaxed);
    }
}

/// Build the shell menu, fill its submenus, read it. Returns the menu to keep alive with its items.
unsafe fn list(hwnd: HWND, paths: &[String], background: bool) -> R<(IContextMenu, HMENU, Vec<ShellItem>)> {
    let cm = context_menu(hwnd, paths, background)?;
    let menu = CreatePopupMenu().map_err(es)?;
    let hr = cm.QueryContextMenu(menu, 0, FIRST, LAST, CMF_NORMAL | CMF_EXPLORE);
    if hr.is_err() {
        let _ = DestroyMenu(menu);
        return Err(es(hr.message()));
    }
    let cm3: Option<IContextMenu3> = cm.cast().ok();
    let cm2: Option<IContextMenu2> = cm.cast().ok();
    let mut send_to = Vec::new();
    if init_submenus(&cm, cm3.as_ref(), cm2.as_ref(), menu, &mut send_to) {
        pump(PUMP);
    }
    let raw = walk(&cm, menu, &send_to);
    let items = prune(if background { raw } else { without_properties(raw) });
    Ok((cm, menu, items))
}

/// Send each submenu the WM_INITMENUPOPUP it gets when opened, which fills lazy ones ("Open with",
/// "New") without showing anything. True if any was sent. Collects the submenus that already had
/// MNS_CHECKORBMP: before this init only "Send to" has it; the init gives it to every submenu.
unsafe fn init_submenus(cm: &IContextMenu, cm3: Option<&IContextMenu3>, cm2: Option<&IContextMenu2>, menu: HMENU, send_to: &mut Vec<isize>) -> bool {
    let mut any = false;
    for i in 0..GetMenuItemCount(Some(menu)).max(0) {
        let mut mii = MENUITEMINFOW { cbSize: std::mem::size_of::<MENUITEMINFOW>() as u32, fMask: MIIM_ID | MIIM_SUBMENU, ..Default::default() };
        if GetMenuItemInfoW(menu, i as u32, true, &mut mii).is_err() || mii.hSubMenu.is_invalid() {
            continue;
        }
        let sub = mii.hSubMenu;
        let mut mi = MENUINFO { cbSize: std::mem::size_of::<MENUINFO>() as u32, fMask: MIM_STYLE, ..Default::default() };
        if GetMenuInfo(sub, &mut mi).is_ok() && (mi.dwStyle & MNS_CHECKORBMP).0 != 0 {
            send_to.push(sub.0 as isize);
            continue;
        }
        // Left unfilled, a submenu without a verb keeps only verbless placeholders and `prune` drops
        // it. Filling those can block: "Cast to Device" searched the network for 9 s here.
        // A submenu's verb is often its first leaf's ("Open with" shares its id with "Choose another
        // app" = openas); where it has none, the submenu silently stays out of the inline list.
        if verb(cm, mii.wID).is_none() {
            continue;
        }
        let (wp, lp) = (WPARAM(sub.0 as usize), LPARAM(i as isize));
        if let Some(c) = cm3 {
            let mut res = LRESULT(0);
            let _ = c.HandleMenuMsg2(WM_INITMENUPOPUP, wp, lp, Some(&mut res));
        } else if let Some(c) = cm2 {
            let _ = c.HandleMenuMsg(WM_INITMENUPOPUP, wp, lp);
        }
        init_submenus(cm, cm3, cm2, sub, send_to);
        any = true;
    }
    any
}

/// Let async submenu fillers post back. A WM_WAKE dispatched here is harmless: the worker's
/// loop keeps reading the channel until it is empty.
unsafe fn pump(d: Duration) {
    let end = Instant::now() + d;
    let mut msg = MSG::default();
    while Instant::now() < end {
        while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}

unsafe fn walk(cm: &IContextMenu, menu: HMENU, send_to: &[isize]) -> Vec<ShellItem> {
    let mut out = Vec::new();
    for i in 0..GetMenuItemCount(Some(menu)).max(0) {
        let mut buf = [0u16; 512];
        let mut mii = MENUITEMINFOW {
            cbSize: std::mem::size_of::<MENUITEMINFOW>() as u32,
            fMask: MIIM_FTYPE | MIIM_ID | MIIM_STRING | MIIM_SUBMENU | MIIM_STATE | MIIM_BITMAP | MIIM_CHECKMARKS,
            dwTypeData: PWSTR(buf.as_mut_ptr()),
            cch: buf.len() as u32 - 1,
            ..Default::default()
        };
        if GetMenuItemInfoW(menu, i as u32, true, &mut mii).is_err() {
            continue;
        }
        let sub = !mii.hSubMenu.is_invalid();
        let mut it = ShellItem {
            id: mii.wID,
            label: clean(&String::from_utf16_lossy(&buf[..(mii.cch as usize).min(buf.len())])),
            sep: (mii.fType & MFT_SEPARATOR).0 != 0,
            disabled: (mii.fState & MFS_DISABLED).0 != 0,
            sub,
            ..Default::default()
        };
        if !it.sep {
            it.verb = verb(cm, mii.wID);
            // Defender, Share and a few others set the checkmark bitmap instead
            it.icon = icon_url(mii.hbmpItem).or_else(|| icon_url(mii.hbmpUnchecked));
        }
        if sub {
            it.send_to_style = send_to.contains(&(mii.hSubMenu.0 as isize));
            it.items = walk(cm, mii.hSubMenu, send_to);
        }
        out.push(it);
    }
    out
}

/// The item's canonical verb ("open", "delete", "copyaspath"), when its handler gives one.
/// Older handlers only answer the ANSI form.
unsafe fn verb(cm: &IContextMenu, id: u32) -> Option<String> {
    if !(FIRST..=LAST).contains(&id) {
        return None;
    }
    let idx = (id - FIRST) as usize;
    let mut vw = [0u16; 256];
    if cm.GetCommandString(idx, GCS_VERBW, None, PSTR(vw.as_mut_ptr() as *mut u8), vw.len() as u32).is_ok() {
        let len = vw.iter().position(|&c| c == 0).unwrap_or(vw.len());
        if len > 0 {
            return Some(String::from_utf16_lossy(&vw[..len]));
        }
    }
    let mut va = [0u8; 256];
    cm.GetCommandString(idx, GCS_VERBA, None, PSTR(va.as_mut_ptr()), va.len() as u32).ok()?;
    let len = va.iter().position(|&c| c == 0).unwrap_or(va.len());
    (len > 0).then(|| String::from_utf8_lossy(&va[..len]).into_owned())
}

/// A menu item's bitmap as a PNG data URL. The bitmap belongs to the item's handler: never freed here.
unsafe fn icon_url(b: HBITMAP) -> Option<String> {
    // null, HBMMENU_CALLBACK (-1) and the HBMMENU_* system glyphs (1..=11) aren't real bitmaps
    if (-1..=11).contains(&(b.0 as isize)) {
        return None;
    }
    let png = bitmap_png(b, 64)?;
    Some(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(png)))
}

unsafe fn invoke(cm: &IContextMenu, id: u32, owner: HWND) -> R<()> {
    let verb = (id - FIRST) as usize; // MAKEINTRESOURCE(id - idCmdFirst)
    let info = CMINVOKECOMMANDINFOEX {
        cbSize: std::mem::size_of::<CMINVOKECOMMANDINFOEX>() as u32,
        fMask: CMIC_MASK_UNICODE,
        hwnd: owner,
        lpVerb: PCSTR(verb as *const u8),
        lpVerbW: PCWSTR(verb as *const u16),
        nShow: SW_SHOWNORMAL.0,
        ..Default::default()
    };
    cm.InvokeCommand(&info as *const _ as *const CMINVOKECOMMANDINFO).map_err(es)
}

/// The shell's own items for `paths` (one folder), or with `background` for empty space in the folder
/// `paths[0]`, minus the verbs Folio handles itself. Send `shell_menu_close` when the menu closes.
#[tauri::command]
pub async fn shell_menu_items(paths: Vec<String>, background: bool) -> R<ShellMenu> {
    if paths.is_empty() {
        return Err("Nothing selected".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let (tx, rx) = channel();
        let (hwnd, busy) = send(Req::List { paths, background, reply: tx }, true)?;
        let start = Instant::now();
        loop {
            match rx.recv_timeout(Duration::from_millis(250)) {
                Ok(r) => return r,
                Err(RecvTimeoutError::Timeout) => {
                    // Queued behind an invoke that never returns: give up, but keep the worker (an
                    // invoke may legitimately sit on its dialog)
                    if start.elapsed() > WAIT_CAP {
                        return Err("The shell menu didn't respond".into());
                    }
                    let since = busy.load(Ordering::SeqCst);
                    if since != 0 && now_ms().saturating_sub(since) > LIST_TIMEOUT.as_millis() as u64 {
                        abandon(hwnd);
                        return Err("The shell menu didn't respond".into());
                    }
                }
                Err(e) => return Err(es(e)),
            }
        }
    })
    .await
    .map_err(es)?
}

/// Run item `id` of a listed menu; its windows are owned by Folio's window.
#[tauri::command]
pub async fn shell_menu_invoke(window: tauri::WebviewWindow, token: u64, id: u32) -> R<()> {
    let owner = window.hwnd().map_err(es)?.0 as isize; // HWND isn't Send
    tauri::async_runtime::spawn_blocking(move || {
        let (tx, rx) = channel();
        send(Req::Invoke { token, id, owner, at: Instant::now(), reply: tx }, false)?;
        // no timeout: an item may wait on its own dialog ("Open with › Choose another app")
        rx.recv().map_err(|_| EXPIRED.to_string())?
    })
    .await
    .map_err(es)?
}

/// Release a listed menu. Unknown or already released tokens are fine.
#[tauri::command]
pub async fn shell_menu_close(token: u64) -> R<()> {
    let _ = send(Req::Close { token }, false);
    Ok(())
}

// ---------------------------------------------------------------- icons

/// Native icons as PNG data URLs. A key is either ".ext" (icon for that file type)
/// or a full path (files with their own icon, like .exe and .lnk). `big`: 256px icons for large tiles;
/// a type with no real 256px art is left out (Windows pads its 48px icon into a corner), so the UI keeps the 48px one.
#[tauri::command]
pub async fn file_icons(keys: Vec<String>, big: bool) -> R<HashMap<String, String>> {
    tauri::async_runtime::spawn_blocking(move || {
        let com = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        let mut out = HashMap::new();
        if let Ok(list) = unsafe { SHGetImageList::<IImageList>((if big { SHIL_JUMBO } else { SHIL_EXTRALARGE }) as i32) } {
            for k in keys {
                if let Some(png) = unsafe { icon_png(&list, &k, big) } {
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

unsafe fn icon_png(list: &IImageList, key: &str, big: bool) -> Option<Vec<u8>> {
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
    if big && drawn_extent(w, &px) <= 64 {
        return None;
    }
    let mut png = Vec::new();
    let mut enc = png::Encoder::new(&mut png, w, h);
    enc.set_color(png::ColorType::Rgba);
    enc.set_depth(png::BitDepth::Eight);
    enc.write_header().ok()?.write_image_data(&px).ok()?;
    Some(png)
}

/// How far right / down the visible pixels reach (RGBA, `w` wide): a small icon padded into a big canvas stays small.
fn drawn_extent(w: u32, px: &[u8]) -> u32 {
    let mut ext = 0;
    for (i, p) in px.chunks_exact(4).enumerate() {
        if p[3] > 8 {
            let (x, y) = (i as u32 % w.max(1), i as u32 / w.max(1));
            ext = ext.max(x + 1).max(y + 1);
        }
    }
    ext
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
    // a handler that ignores the size anyway: skip it rather than ship megabytes
    let png = bitmap_png(bmp, side * 2);
    let _ = DeleteObject(HGDIOBJ(bmp.0));
    png
}

/// A 32-bit HBITMAP of at most `max` px a side as PNG. The caller still owns `bmp`.
unsafe fn bitmap_png(bmp: HBITMAP, max: i32) -> Option<Vec<u8>> {
    let mut bm = BITMAP::default();
    GetObjectW(HGDIOBJ(bmp.0), std::mem::size_of::<BITMAP>() as i32, Some(&mut bm as *mut _ as *mut c_void));
    let (w, h) = (bm.bmWidth, bm.bmHeight.abs());
    let fits = w > 0 && h > 0 && w <= max && h <= max;
    let dc = CreateCompatibleDC(None);
    let px = if fits { bitmap_bits(dc, bmp, w, h) } else { None };
    let _ = DeleteDC(dc);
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
    fn padded_small_icon_is_not_big() {
        // 256 wide canvas, one opaque pixel at (40, 30): reaches 41 across
        let mut px = vec![0u8; 256 * 256 * 4];
        px[(30 * 256 + 40) * 4 + 3] = 255;
        assert_eq!(drawn_extent(256, &px), 41);
        px[(200 * 256 + 10) * 4 + 3] = 255;
        assert_eq!(drawn_extent(256, &px), 201);
        assert_eq!(drawn_extent(256, &[]), 0);
    }

    #[test]
    fn labels_lose_mnemonics_and_shortcut_text() {
        assert_eq!(clean("Se&nd to"), "Send to");
        assert_eq!(clean("Tom && Jerry"), "Tom & Jerry");
        assert_eq!(clean("&Open\tCtrl+O"), "Open");
        assert_eq!(clean("trailing&"), "trailing");
        assert_eq!(clean("ផ្ញើ&ទៅ"), "ផ្ញើទៅ");
    }

    fn leaf(id: u32, label: &str, verb: Option<&str>) -> ShellItem {
        ShellItem { id, label: label.into(), verb: verb.map(Into::into), ..Default::default() }
    }
    fn sep() -> ShellItem {
        ShellItem { sep: true, ..Default::default() }
    }
    fn sub(label: &str, verb: Option<&str>, items: Vec<ShellItem>) -> ShellItem {
        ShellItem { label: label.into(), verb: verb.map(Into::into), sub: true, items, ..Default::default() }
    }
    fn labels(v: &[ShellItem]) -> Vec<String> {
        v.iter().map(|i| if i.sep { "--".into() } else { i.label.clone() }).collect()
    }

    #[test]
    fn verbs_that_bypass_folio_are_dropped_in_any_case() {
        for v in [
            "open", "Open", "cut", "copy", "COPY", "paste", "pastelink", "delete", "Delete", "rename", "link", "New", "NewFolder", "newlink",
            "copyto", "moveto", "format", "rotate90", "rotate270", "WinRAR_Add", "WinRAR_EmailArc", "Windows.Share",
            "OpenInFilePilot", "FilePilotHere",
        ] {
            assert!(blocked(v), "{v} should be blocked");
        }
        for v in ["copyaspath", "properties", "openas", "Print", "Edit", "WinRAR_AddTo", "runas", "pintohome", "{DB6BACB1-FC31-4B28-9C53-7240A4F98404}"] {
            assert!(!blocked(v), "{v} should be kept");
        }
    }

    #[test]
    fn prune_keeps_harmless_items_and_tidies_separators() {
        let mut disabled = leaf(9, "Searching for devices...", None);
        disabled.disabled = true;
        let items = vec![
            sep(),
            leaf(147, "Open", Some("open")),
            leaf(148, "Edit", Some("Edit")),
            sep(),
            sub("Open with", Some("openas"), vec![leaf(104, "Notepad", None), sep(), leaf(102, "Choose another app", Some("openas"))]),
            sub("Cast to Device", None, vec![disabled]),
            sep(),
            sep(),
            leaf(78, "Copy as path", Some("copyaspath")),
            leaf(90, "", None), // no text: owner-drawn
            leaf(0, "Outside the command range", None), // not invokable by id
            sep(),
            leaf(25, "Cut", Some("cut")),
            leaf(26, "Copy", Some("copy")),
            sep(),
            leaf(18, "Delete", Some("delete")),
            sep(),
        ];
        let out = prune(items);
        assert_eq!(labels(&out), ["Edit", "--", "Open with", "--", "Copy as path"]);
        assert_eq!(labels(&out[2].items), ["Notepad", "--", "Choose another app"]);
    }

    #[test]
    fn prune_drops_send_to_and_new_submenus() {
        let send_to = || vec![leaf(29, "Bluetooth device", None), leaf(31, "Desktop (create shortcut)", None)];
        // marked by its menu style, even when an id clash hands it a leaf's verb
        let mut styled = sub("Send to", Some("openas"), send_to());
        styled.send_to_style = true;
        // unmarked, but neither it nor any child has a verb
        let verbless = sub("ផ្ញើទៅ", None, send_to());
        // New: its own verb, or any blocked child
        let new = sub("New", Some("New"), vec![leaf(19, "Folder", Some("NewFolder")), leaf(34, "Text Document", Some(".txt"))]);
        let new_clash = sub("New", Some("AnyCode"), vec![leaf(19, "Folder", Some("NewFolder"))]);
        // a submenu that fills to nothing
        let empty = sub("ArmouryCrate", Some("GameLibrary"), vec![]);
        let keep = sub("MEGA", Some("{F9E3E837-B080-4BB1-A508-632CC3E751B7}"), vec![leaf(162, "Upload to MEGA", None)]);
        let out = prune(vec![styled, verbless, new, new_clash, empty, keep, leaf(20, "Properties", Some("properties"))]);
        assert_eq!(labels(&out), ["MEGA", "Properties"]);
    }

    #[test]
    fn row_menus_lose_the_shell_properties() {
        let items = || vec![leaf(78, "Copy as path", Some("copyaspath")), sep(), leaf(20, "Properties", Some("properties"))];
        assert_eq!(labels(&prune(without_properties(items()))), ["Copy as path"]);
        assert_eq!(labels(&prune(items())), ["Copy as path", "--", "Properties"]);
    }

    #[test]
    fn invokable_ids_are_the_kept_leaves_only() {
        let out = prune(vec![
            leaf(18, "Delete", Some("delete")),
            sub("Open with", Some("openas"), vec![leaf(104, "Notepad", None), leaf(102, "Choose another app", Some("openas"))]),
            leaf(78, "Copy as path", Some("copyaspath")),
        ]);
        let mut ids = Vec::new();
        leaf_ids(&out, &mut ids);
        ids.sort();
        assert_eq!(ids, [78, 102, 104]);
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




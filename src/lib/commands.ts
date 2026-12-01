import { api } from './api'
import { type Key } from './i18n.svelte'
import { t } from './i18n.svelte'
import { DRIVES, isWin } from './paths'
import {
  activePane, activeTab, addTab, app, calcSizes, closeTab, compressItems, copyText, copyToClipboard,
  deleteItems, extractItems, flashKey, goBack, goForward, goUp, invertSelection, MAX_PANES, newFile,
  newFolder, openEntry, otherPane, paste, refresh, reopenTab, selectAll, selectByPattern, selectOnly,
  selectRange, selectTab, setPaneCount, settings, showProps, startFlash, startRename, stopSearch,
  targetEntries, targets, toast, toggleBookmark, transfer, ui, updateTitle, type GroupBy, type Tab,
} from './store.svelte'

export type Command = { id: string; label?: Key; keys: string[]; run: () => void }

const tab = () => activeTab()
const errToast = (e: unknown) => toast(String(e), 'error')
const notDrives = () => tab().path !== DRIVES

export const commands: Command[] = [
  { id: 'palette', label: 'commandPalette', keys: ['Ctrl+P', 'Ctrl+Shift+P', 'F1'], run: () => openPalette('') },
  { id: 'newTab', label: 'newTab', keys: ['Ctrl+T'], run: () => addTab(app.activePane, tab().path) },
  { id: 'closeTab', label: 'closeTab', keys: ['Ctrl+W', 'Ctrl+F4'], run: () => closeTab(app.activePane, activePane().active) },
  { id: 'reopenTab', label: 'reopenTab', keys: ['Ctrl+Shift+T'], run: reopenTab },
  { id: 'nextTab', keys: ['Ctrl+Tab', 'Ctrl+PageDown'], run: () => cycleTab(1) },
  { id: 'prevTab', keys: ['Ctrl+Shift+Tab', 'Ctrl+PageUp'], run: () => cycleTab(-1) },
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({
    id: 'tab' + n,
    keys: ['Alt+' + n],
    run: () => selectTab(app.activePane, n === 9 ? activePane().tabs.length - 1 : n - 1),
  })),
  { id: 'toggleDual', label: 'toggleDual', keys: ['Ctrl+\\', 'F3'], run: () => setPaneCount(settings.paneCount > 1 ? 1 : 2) },
  ...[1, 2, 3, 4].map((n) => ({
    id: 'layout' + n,
    label: ('layout' + n) as Key,
    keys: ['Ctrl+Alt+' + n],
    run: () => setPaneCount(n),
  })),
  { id: 'switchPane', label: 'switchPane', keys: ['Tab'], run: () => switchPane(1) },
  { id: 'prevPane', label: 'prevPane', keys: ['Shift+Tab'], run: () => switchPane(-1) },
  { id: 'flashJump', label: 'flashJump', keys: ['Ctrl+J'], run: startFlash },
  { id: 'selectPattern', label: 'selectPattern', keys: ['Ctrl+Shift+A'], run: () => selectByPattern(tab()) },
  { id: 'groupBy', label: 'groupBy', keys: [], run: cycleGroup },
  { id: 'compress', label: 'compress', keys: [], run: () => compressItems(tab()) },
  { id: 'extract', label: 'extract', keys: [], run: () => extractItems(tab()) },
  { id: 'duplicate', label: 'duplicate', keys: ['Ctrl+Shift+D'], run: () => duplicate(tab()) },
  { id: 'moreOptions', label: 'moreOptions', keys: ['Shift+F10'], run: () => nativeMenuAtFocus() },
  { id: 'togglePreview', label: 'togglePreview', keys: ['Alt+P', 'Space'], run: () => (settings.preview = !settings.preview) },
  { id: 'toggleHidden', label: 'toggleHidden', keys: ['Ctrl+H'], run: () => (settings.showHidden = !settings.showHidden) },
  { id: 'toggleSidebar', label: 'toggleSidebar', keys: ['Ctrl+B'], run: () => (settings.sidebar = !settings.sidebar) },
  { id: 'viewDetails', label: 'viewDetails', keys: ['Ctrl+1'], run: () => (settings.view = 'details') },
  { id: 'viewGrid', label: 'viewGrid', keys: ['Ctrl+2'], run: () => (settings.view = 'grid') },
  { id: 'newFolder', label: 'newFolder', keys: ['Ctrl+Shift+N'], run: () => newFolder(tab()) },
  { id: 'newFile', label: 'newFile', keys: ['Ctrl+Alt+N'], run: () => newFile(tab()) },
  { id: 'rename', label: 'rename', keys: ['F2'], run: () => startRename(tab()) },
  { id: 'bulkRename', label: 'bulkRename', keys: ['Ctrl+F2'], run: () => { const p = targets(tab()); if (p.length && notDrives()) app.bulkRename = p } },
  { id: 'delete', label: 'delete', keys: ['Delete'], run: () => deleteItems(tab(), false) },
  { id: 'deletePermanent', label: 'deletePermanent', keys: ['Shift+Delete'], run: () => deleteItems(tab(), true) },
  { id: 'copy', label: 'copy', keys: ['Ctrl+C'], run: () => copyToClipboard(tab(), 'copy') },
  { id: 'cut', label: 'cut', keys: ['Ctrl+X'], run: () => copyToClipboard(tab(), 'cut') },
  { id: 'paste', label: 'paste', keys: ['Ctrl+V'], run: () => paste(tab()) },
  { id: 'copyPath', label: 'copyPath', keys: ['Ctrl+Shift+C'], run: () => { const p = targets(tab()); copyText(p.length ? p.join('\n') : tab().path) } },
  { id: 'copyName', label: 'copyName', keys: ['Ctrl+Alt+C'], run: () => { const e = targetEntries(tab()); if (e.length) copyText(e.map((x) => x.name).join('\n')) } },
  { id: 'selectAll', label: 'selectAll', keys: ['Ctrl+A'], run: () => selectAll(tab()) },
  { id: 'invertSelection', label: 'invertSelection', keys: ['Ctrl+I'], run: () => invertSelection(tab()) },
  { id: 'refresh', label: 'refresh', keys: ['F5', 'Ctrl+R'], run: () => refresh(tab()) },
  { id: 'goUp', label: 'goUp', keys: ['Alt+ArrowUp', 'Backspace'], run: () => (tab().searchActive ? stopSearch(tab()) : goUp(tab())) },
  { id: 'back', label: 'back', keys: ['Alt+ArrowLeft', 'BrowserBack'], run: () => goBack(tab()) },
  { id: 'forward', label: 'forward', keys: ['Alt+ArrowRight', 'BrowserForward'], run: () => goForward(tab()) },
  { id: 'openTerminal', label: 'openTerminal', keys: ['Ctrl+`'], run: () => notDrives() && api.terminal(tab().path).catch(errToast) },
  { id: 'reveal', label: 'reveal', keys: ['Ctrl+Shift+E'], run: () => { const p = targets(tab())[0] ?? tab().path; if (p !== DRIVES) api.reveal(p).catch(errToast) } },
  { id: 'bookmarkAdd', label: 'bookmarkAdd', keys: ['Ctrl+D'], run: () => toggleBookmark(tab().path) },
  { id: 'focusFilter', label: 'focusFilter', keys: ['Ctrl+F'], run: () => ui.focusFilter[app.activePane]() },
  { id: 'searchSub', label: 'searchSub', keys: ['Ctrl+Shift+F'], run: () => ui.focusFilter[app.activePane]('\u0000search') },
  { id: 'focusAddress', label: 'focusAddress', keys: ['Ctrl+L', 'Alt+D'], run: () => ui.editAddress[app.activePane]() },
  { id: 'calcSizes', label: 'calcSizes', keys: ['Ctrl+Shift+S'], run: () => calcSizes(tab()) },
  { id: 'copyToOther', label: 'copyToOther', keys: ['Shift+F5'], run: () => toOther('copy') },
  { id: 'moveToOther', label: 'moveToOther', keys: ['Shift+F6'], run: () => toOther('move') },
  { id: 'properties', label: 'properties', keys: ['Alt+Enter'], run: () => { const e = targetEntries(tab())[0]; if (e) showProps(e) } },
  { id: 'openWith', label: 'openWith', keys: [], run: () => { const e = targetEntries(tab())[0]; if (e && !e.isDir) api.openWith(e.path).catch(errToast) } },
  { id: 'settings', label: 'settings', keys: ['Ctrl+,'], run: () => (app.settingsOpen = true) },
  { id: 'switchLang', label: 'switchLang', keys: ['Ctrl+Shift+L'], run: () => { settings.lang = settings.lang === 'en' ? 'km' : 'en'; queueMicrotask(updateTitle) } },
  { id: 'toggleTheme', label: 'toggleTheme', keys: [], run: () => (settings.theme = document.documentElement.dataset.scheme === 'dark' ? 'light' : 'dark') },
]

export function openPalette(text: string) {
  app.paletteText = text
  app.palette = true
}

function cycleTab(d: number) {
  const p = activePane()
  const n = p.tabs.length
  selectTab(app.activePane, (p.active + d + n) % n)
}

function switchPane(d: number) {
  const n = Math.min(MAX_PANES, settings.paneCount)
  if (n < 2) return
  app.activePane = (app.activePane + d + n) % n
  ui.focusList[app.activePane]()
  updateTitle()
}

const GROUPS: GroupBy[] = ['none', 'type', 'date']
export const GROUP_LABEL: Record<GroupBy, Key> = { none: 'groupNone', type: 'type', date: 'modified' }
function cycleGroup() {
  settings.groupBy = GROUPS[(GROUPS.indexOf(settings.groupBy) + 1) % GROUPS.length]
  toast(`${t('groupBy')}: ${t(GROUP_LABEL[settings.groupBy])}`)
}

export function duplicate(tb: Tab) {
  if (tb.path !== DRIVES && !tb.searchActive) transfer('copy', targets(tb), tb.path)
}

/** Explorer's own context menu for the selection, at a client point in CSS px. Windows only. */
export function nativeMenu(tb: Tab, x: number, y: number, extended = false) {
  const p = targets(tb)
  if (!p.length || !isWin) return
  const r = window.devicePixelRatio || 1
  api.shellMenu(p, Math.round(x * r), Math.round(y * r), extended).catch(errToast)
}

function nativeMenuAtFocus() {
  const b = document.querySelector('.item.focus, .tile.focus')?.getBoundingClientRect()
  nativeMenu(tab(), b ? b.left + 40 : 200, b ? b.bottom : 200)
}

function toOther(kind: 'copy' | 'move') {
  if (settings.paneCount < 2) {
    setPaneCount(2)
    return
  }
  transfer(kind, targets(tab()), otherPane().tab.path)
}

// ------------------------------------------------------------------ keyboard

const CODE_KEYS: Record<string, string> = {
  Backslash: '\\', Backquote: '`', Comma: ',', Period: '.', Slash: '/', Minus: '-', Equal: '=',
  BracketLeft: '[', BracketRight: ']', Semicolon: ';', Quote: "'",
}

/** Build "Ctrl+Shift+N" from an event. Letters/digits come from e.code so shortcuts work with the Khmer keyboard layout too. */
export function keyString(e: KeyboardEvent) {
  let k = e.key
  if (e.code.startsWith('Key')) k = e.code.slice(3)
  else if (e.code.startsWith('Digit')) k = e.code.slice(5)
  else if (CODE_KEYS[e.code]) k = CODE_KEYS[e.code]
  else if (e.key === ' ') k = 'Space'
  const parts: string[] = []
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl')
  if (e.altKey) parts.push('Alt')
  if (e.shiftKey && k.length > 1) parts.push('Shift')
  else if (e.shiftKey && /^[A-Z0-9`\\,./\-=[\];']$/.test(k)) parts.push('Shift')
  parts.push(k)
  return parts.join('+')
}

/** A command's keys after the user's overrides (Settings → Keyboard shortcuts). */
export const keysOf = (c: Command) => settings.keys[c.id] ?? c.keys

// Rebuilt per key press: ~70 commands, and overrides can change at any time.
function keyMap() {
  const m = new Map<string, Command>()
  for (const c of commands) for (const k of keysOf(c)) m.set(k, c)
  return m
}

export function shortcutFor(id: string) {
  const c = commands.find((x) => x.id === id)
  return c ? (keysOf(c)[0] ?? '') : ''
}

function isPrintable(e: KeyboardEvent) {
  if (e.ctrlKey || e.altKey || e.metaKey) return false
  return e.key.length === 1 ? e.key !== ' ' : /[^\x00-\x7F]/.test(e.key)
}

/** Global keyboard handler (installed by App). */
// WebView2 browser shortcuts that would reload or print the app
const BROWSER_KEYS = new Set(['F5', 'Ctrl+R', 'Ctrl+Shift+R', 'Ctrl+F5', 'Ctrl+P', 'Ctrl+F', 'Ctrl+G', 'Ctrl+U', 'Ctrl+J', 'F3', 'F7', 'Ctrl+S', 'Ctrl+O', 'Ctrl+N'])

export function handleKey(e: KeyboardEvent) {
  if (BROWSER_KEYS.has(keyString(e))) e.preventDefault()
  if (app.dialog || app.palette || app.settingsOpen || app.bulkRename) return
  if (app.menu) return // ContextMenu handles its own keys
  if (app.flash) {
    e.preventDefault()
    if (/^Key[A-Z]$/.test(e.code) && !e.ctrlKey && !e.altKey) flashKey(e.code.slice(3).toLowerCase(), e.shiftKey)
    else if (e.key === 'Backspace') app.flash.typed = app.flash.typed.slice(0, -1)
    else if (!['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) app.flash = null
    return
  }
  const keys = keyMap()
  const el = e.target as HTMLElement
  const inInput = el?.closest?.('input, textarea, select, [contenteditable]')
  const ks = keyString(e)

  if (inInput) {
    // Only a few global shortcuts work while typing
    if (['Ctrl+P', 'Ctrl+Shift+P', 'F1', 'Ctrl+T', 'Ctrl+W', 'Ctrl+Tab', 'Ctrl+Shift+Tab', 'F5', 'Ctrl+R'].includes(ks)) {
      e.preventDefault()
      keys.get(ks)?.run()
    }
    return
  }

  if (listNav(e, tab())) {
    e.preventDefault()
    return
  }

  const cmd = keys.get(ks)
  if (cmd) {
    e.preventDefault()
    cmd.run()
    return
  }

  if (isPrintable(e)) {
    e.preventDefault()
    ui.focusFilter[app.activePane](e.key)
  } else if (e.key === 'Escape') {
    const t = tab()
    if (t.searchActive) stopSearch(t)
    else if (t.filter) t.filter = ''
    else t.selected = new Set()
  }
}

/** Arrow keys, Home/End, PageUp/Down, Enter. Returns true if handled. */
function listNav(e: KeyboardEvent, t: Tab) {
  if (e.altKey) return false
  const v = t.view
  if (!v.length) return false
  const cols = settings.view === 'grid' ? Math.max(1, gridInfo.cols[app.activePane]) : 1
  const page = Math.max(1, gridInfo.pageRows[app.activePane] - 1) * cols
  let i = v.findIndex((x) => x.path === t.focus)
  let d = 0
  switch (e.key) {
    case 'ArrowDown': d = cols; break
    case 'ArrowUp': d = -cols; break
    case 'ArrowRight': if (cols === 1) return false; d = 1; break
    case 'ArrowLeft': if (cols === 1) return false; d = -1; break
    case 'PageDown': d = page; break
    case 'PageUp': d = -page; break
    case 'Home': i = 0; d = 0; break
    case 'End': i = v.length - 1; d = 0; break
    case 'Enter': {
      if (e.shiftKey) return false
      const entries = targetEntries(t)
      if (!entries.length) return false
      if (e.ctrlKey) entries.filter((x) => x.isDir).forEach((x) => openEntry(t, x, 'tab'))
      else if (entries.length === 1 || entries.every((x) => !x.isDir)) entries.forEach((x) => openEntry(t, x))
      else openEntry(t, entries[0])
      return true
    }
    default:
      return false
  }
  if (e.ctrlKey && !e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) return false
  const next = v[Math.max(0, Math.min(v.length - 1, (i < 0 ? 0 : i + d)))]
  if (e.shiftKey) selectRange(t, next.path)
  else if (e.ctrlKey) t.focus = next.path
  else selectOnly(t, next.path)
  t.scrollToFocus++
  return true
}

/** FileList reports its geometry here so keyboard paging works per pane. */
export const gridInfo = { cols: [1, 1], pageRows: [20, 20] }

export function runCommand(id: string) {
  commands.find((c) => c.id === id)?.run()
}

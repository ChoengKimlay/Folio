import { getCurrentWindow } from '@tauri-apps/api/window'
import { tick } from 'svelte'
import type { GlyphName } from './components/Glyph.svelte'
import { api } from './api'
import { type Key } from './i18n.svelte'
import { t } from './i18n.svelte'
import { collator } from './format'
import { DRIVES, TRASH, driveTitle, isInside, isWin, parent, samePath } from './paths'
import {
  activePane, activeTab, addTab, app, undo, redo, closeTab, closeTabs, compressItems, duplicateTab, shiftTab, copyText, copyToClipboard,
  deleteItems, extractItems, flashKey, goBack, goForward, goUp, invertSelection, MAX_PANES, newFile,
  newFolder, openEntry, otherPane, paste, refresh, reopenTab, selectAll, selectByPattern, selectOnly,
  selectRange, selectTab, setPaneCount, setZoom, settings, stepFont, zoomOf, showProps, startFlash, startRename, stopSearch,
  targetEntries, targets, toast, toggleBookmark, transfer, ui, updateTitle, groupFn, navigate, sys, typeKey,
  applyLayout, confirmBox, currentLayout, layouts, prompt, cycleFolderView, groupOf, setGroup, setView, toggleTree,
  treeAll, viewOf, pasteShortcuts, restoreView, setDefaultView, purgeItems, restoreItems, splitPane, closePane, evenPanes, selectPaneDir, openWindow,
  type GroupBy, type MenuItem, type Tab,
} from './store.svelte'

export type Command = { id: string; label?: Key; keys: string[]; run: () => void }

const tab = () => activeTab()
const errToast = (e: unknown) => toast(String(e), 'error')
// Real folders only: not This PC, and not the Recycle Bin (its items are raw $R files that must not be renamed or moved)
const notDrives = () => tab().path !== DRIVES && tab().path !== TRASH

export const commands: Command[] = [
  { id: 'palette', label: 'commandPalette', keys: ['Ctrl+P', 'Ctrl+Shift+P', 'F1'], run: () => openPalette('') },
  { id: 'newTab', label: 'newTab', keys: ['Ctrl+T'], run: () => addTab(app.activePane, tab().path) },
  { id: 'closeTab', label: 'closeTab', keys: ['Ctrl+W', 'Ctrl+F4'], run: () => closeTab(app.activePane, activePane().active) },
  { id: 'reopenTab', label: 'reopenTab', keys: ['Ctrl+Shift+T'], run: reopenTab },
  { id: 'undo', label: 'undo', keys: ['Ctrl+Z'], run: undo },
  { id: 'redo', label: 'redo', keys: ['Ctrl+Y', 'Ctrl+Shift+Z'], run: redo },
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
  { id: 'zoomIn', label: 'zoomIn', keys: ['Ctrl+Alt+='], run: () => zoomBy(0.25) },
  { id: 'zoomOut', label: 'zoomOut', keys: ['Ctrl+Alt+-'], run: () => zoomBy(-0.25) },
  { id: 'zoomReset', label: 'zoomReset', keys: ['Ctrl+Alt+0'], run: () => setZoom(tab(), 1) },
  { id: 'fontUp', label: 'fontUp', keys: ['Ctrl+Shift+='], run: () => stepFont(1) },
  { id: 'fontDown', label: 'fontDown', keys: ['Ctrl+-'], run: () => stepFont(-1) },
  { id: 'fontReset', label: 'fontReset', keys: ['Ctrl+0'], run: () => stepFont(0) },
  { id: 'toggleSelect', label: 'toggleSelect', keys: ['Ctrl+Space'], run: () => toggleFocused(tab()) },
  { id: 'collapseGroups', label: 'collapseGroups', keys: [], run: () => collapseGroups(tab(), true) },
  { id: 'expandGroups', label: 'expandGroups', keys: [], run: () => collapseGroups(tab(), false) },
  { id: 'duplicateTab', label: 'duplicateTab', keys: [], run: () => duplicateTab(app.activePane, activePane().active) },
  { id: 'closeOtherTabs', label: 'closeOtherTabs', keys: [], run: () => { const a = activePane().active; closeTabs(app.activePane, (i) => i !== a) } },
  { id: 'closeTabsLeft', label: 'closeTabsLeft', keys: [], run: () => { const a = activePane().active; closeTabs(app.activePane, (i) => i < a) } },
  { id: 'closeTabsRight', label: 'closeTabsRight', keys: [], run: () => { const a = activePane().active; closeTabs(app.activePane, (i) => i > a) } },
  { id: 'closeAllTabs', label: 'closeAllTabs', keys: ['Ctrl+Shift+W'], run: () => closeTabs(app.activePane, () => true) },
  { id: 'moveTabLeft', label: 'moveTabLeft', keys: ['Ctrl+Shift+PageUp'], run: () => shiftTab(app.activePane, -1) },
  { id: 'moveTabRight', label: 'moveTabRight', keys: ['Ctrl+Shift+PageDown'], run: () => shiftTab(app.activePane, 1) },
  { id: 'increaseSpacing', label: 'increaseSpacing', keys: [], run: () => (settings.rowSpacing = Math.min(4, settings.rowSpacing + 1)) },
  { id: 'decreaseSpacing', label: 'decreaseSpacing', keys: [], run: () => (settings.rowSpacing = Math.max(0, settings.rowSpacing - 1)) },
  { id: 'toggleExt', label: 'toggleExt', keys: [], run: () => (settings.showExt = !settings.showExt) },
  { id: 'toggleFiles', label: 'toggleFiles', keys: [], run: () => (settings.showFiles = !settings.showFiles || !settings.showFolders) },
  { id: 'toggleFolders', label: 'toggleFolders', keys: [], run: () => (settings.showFolders = !settings.showFolders || !settings.showFiles) },
  { id: 'toggleCheckboxes', label: 'toggleCheckboxes', keys: [], run: () => (settings.checkboxes = !settings.checkboxes) },
  { id: 'fitColumns', label: 'fitColumns', keys: ['Ctrl+='], run: () => ui.fitColumns[app.activePane]() },
  { id: 'fullscreen', label: 'fullscreen', keys: ['F11'], run: toggleFullscreen },
  { id: 'typesPopup', label: 'typesPopup', keys: ['Alt+T'], run: () => typesPopup() },
  { id: 'foldersPopup', label: 'foldersPopup', keys: ['Alt+ArrowDown'], run: () => {
    const r = document.querySelector('.pane.active .crumbs, .pane.active .addr')?.getBoundingClientRect()
    foldersPopup(tab(), tab().path, r?.left ?? 200, r?.bottom ?? 100)
  } },
  { id: 'cycleDirOrder', label: 'cycleDirOrder', keys: [], run: () => {
    settings.dirOrder = settings.dirOrder === 'first' ? 'last' : settings.dirOrder === 'last' ? 'mixed' : 'first'
    toast(t(DIR_ORDER_LABEL[settings.dirOrder]))
  } },
  { id: 'copyPathSmart', label: 'copyPathSmart', keys: [], run: () => {
    const p = targets(tab())
    copyText((p.length ? p : [tab().path]).map((x) => (/[\s&()[\]{}^=;!'+,`~]/.test(x) ? `"${x}"` : x)).join('\n'))
  } },
  { id: 'quickCommands', label: 'quickCommands', keys: ['Ctrl+Shift+Q'], run: quickCommands },
  { id: 'layouts', label: 'layouts', keys: [], run: layoutsMenu },
  { id: 'saveLayout', label: 'saveLayout', keys: [], run: saveLayout },
  { id: 'openBin', label: 'openBin', keys: [], run: () => navigate(tab(), TRASH) },
  { id: 'restore', label: 'restore', keys: [], run: () => restoreItems(tab()) },
  { id: 'emptyBin', label: 'emptyBin', keys: [], run: async () => {
    const tb = tab().path === TRASH ? tab() : null
    if (tb) purgeItems(tb, true)
    else {
      await navigate(tab(), TRASH)
      purgeItems(tab(), true)
    }
  } },
  { id: 'pasteShortcut', label: 'pasteShortcut', keys: [], run: () => pasteShortcuts(tab()) },
  { id: 'splitRight', label: 'splitRight', keys: ['Ctrl+Shift+S'], run: () => splitPane('row') },
  { id: 'splitDown', label: 'splitDown', keys: ['Ctrl+S'], run: () => splitPane('col') },
  { id: 'closePane', label: 'closePane', keys: [], run: () => closePane(app.activePane) },
  { id: 'evenPanes', label: 'evenPanes', keys: [], run: evenPanes },
  ...(['left', 'right', 'up', 'down'] as const).map((d) => ({
    id: 'pane' + d[0].toUpperCase() + d.slice(1),
    label: ('pane' + d[0].toUpperCase() + d.slice(1)) as Key,
    keys: ['Ctrl+Alt+Arrow' + d[0].toUpperCase() + d.slice(1)],
    run: () => selectPaneDir(d),
  })),
  { id: 'newWindow', label: 'newWindow', keys: ['Ctrl+N'], run: () => openWindow(tab().path) },
  { id: 'moreOptions', label: 'moreOptions', keys: ['Shift+F10'], run: () => nativeMenuAtFocus() },
  { id: 'togglePreview', label: 'togglePreview', keys: ['Alt+P', 'Space'], run: () => (settings.preview = !settings.preview) },
  { id: 'toggleHidden', label: 'toggleHidden', keys: ['Ctrl+H'], run: () => (settings.showHidden = !settings.showHidden) },
  { id: 'toggleSidebar', label: 'toggleSidebar', keys: ['Ctrl+B'], run: () => (settings.sidebar = !settings.sidebar) },
  { id: 'sideFilter', label: 'sideFilter', keys: ['Alt+F'], run: async () => {
    settings.sidebar = true
    await tick() // the sidebar registers its hook when it mounts
    ui.focusSideFilter()
  } },
  { id: 'viewDetails', label: 'viewDetails', keys: ['Ctrl+1', 'Ctrl+Shift+1'], run: () => setView(tab(), 'details') },
  { id: 'viewTree', label: 'viewTree', keys: ['Ctrl+Shift+2'], run: () => setView(tab(), 'tree') },
  { id: 'viewList', label: 'viewList', keys: ['Ctrl+Shift+3'], run: () => setView(tab(), 'list') },
  { id: 'viewGrid', label: 'viewGrid', keys: ['Ctrl+2'], run: () => setView(tab(), 'grid') },
  ...([['viewMedium', 'Ctrl+Shift+4', 0.75], ['viewLarge', 'Ctrl+Shift+5', 1.25], ['viewXL', 'Ctrl+Shift+6', 2]] as const).map(([id, key, z]) => ({
    id,
    label: id as Key,
    keys: [key],
    run: () => {
      if (tab().path === DRIVES) return
      setView(tab(), 'grid')
      setZoom(tab(), z)
    },
  })),
  // This PC is always Details: no view menu there
  { id: 'viewMenu', label: 'viewMenu', keys: [], run: () => (app.viewPopup = !app.viewPopup && tab().path !== DRIVES) },
  { id: 'folderView', label: 'folderView', keys: [], run: () => cycleFolderView(tab()) },
  { id: 'restoreView', label: 'restoreView', keys: [], run: () => restoreView(tab()) },
  { id: 'setDefaultView', label: 'setDefaultView', keys: [], run: () => setDefaultView(tab()) },
  { id: 'treeExpandAll', label: 'treeExpandAll', keys: [], run: () => treeAll(tab(), true) },
  { id: 'treeCollapseAll', label: 'treeCollapseAll', keys: [], run: () => treeAll(tab(), false) },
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

/** Grow / shrink items in the active folder (Ctrl+wheel does the same in finer steps). */
export function zoomBy(d: number) {
  setZoom(tab(), zoomOf(tab()) + d)
}

function switchPane(d: number) {
  const n = Math.min(MAX_PANES, settings.paneCount)
  if (n < 2) return
  app.activePane = (app.activePane + d + n) % n
  ui.focusList[app.activePane]()
  updateTitle()
}

const GROUPS: GroupBy[] = ['none', 'type', 'date', 'name', 'size', 'created']
export const GROUP_LABEL: Record<GroupBy, Key> = { none: 'groupNone', type: 'type', date: 'modified', name: 'name', size: 'size', created: 'created' }
function cycleGroup() {
  const g = GROUPS[(GROUPS.indexOf(groupOf(tab())) + 1) % GROUPS.length]
  setGroup(tab(), g)
  toast(`${t('groupBy')}: ${t(GROUP_LABEL[g])}`)
}

export const DIR_ORDER_LABEL = { first: 'dirFirst', last: 'dirLast', mixed: 'dirMixed' } as const

/**
 * FilePilot's type dropdown: show or hide each file type in this folder. Stays open while toggling.
 * `at`: open downward from there (the Type column's funnel) instead of above the footer filter.
 */
export function typesPopup(at?: { x: number; y: number }) {
  const tb = tab()
  const counts = new Map<string, number>()
  for (const e of tb.entries) {
    if (!settings.showHidden && e.hidden) continue
    const k = typeKey(e)
    counts.set(k, (counts.get(k) ?? 0) + 1)
  }
  const keys = [...counts.keys()].sort((a, b) => (a === '/' ? -1 : b === '/' ? 1 : a.localeCompare(b)))
  if (!keys.length) return
  const flip = (k: string) => {
    const s = new Set(tb.hiddenTypes)
    if (!s.delete(k)) s.add(k)
    tb.hiddenTypes = s
  }
  const items: MenuItem[] = [
    { label: t('showAllTypes'), icon: 'eye', keep: true, run: () => (tb.hiddenTypes = new Set()) },
    { label: t('hideAllTypes'), keep: true, run: () => (tb.hiddenTypes = new Set(keys)) },
    'sep',
    ...keys.map((k): MenuItem => ({
      label: `${k === '/' ? t('kind_folder') : k ? '.' + k : t('noExtension')}`,
      hint: String(counts.get(k)),
      keep: true,
      checked: () => !tb.hiddenTypes.has(k),
      run: () => flip(k),
    })),
  ]
  if (at) {
    app.menu = { ...at, items }
    return
  }
  // The filter box sits in the pane footer, so the menu opens above it
  const r = document.querySelector('.pane.active .filter')?.getBoundingClientRect()
  app.menu = r ? { x: r.left, y: r.top - 4, items, up: true } : { x: 200, y: 100, items }
}

/** Dropdown of the subfolders of `path` (FilePilot's folder dropdown on the path bar). */
export async function foldersPopup(tb: Tab, path: string, x: number, y: number) {
  const dirs =
    path === DRIVES
      ? sys.drives.map((d) => ({ name: driveTitle(d), path: d.path }))
      : (await api.listDir(path).catch(() => []))
          .filter((e) => e.isDir && (settings.showHidden || !e.hidden))
          .sort((a, b) => collator.compare(a.name, b.name))
  if (!dirs.length) return
  app.menu = { x, y, items: dirs.slice(0, 500).map((d) => ({ label: d.name, icon: 'folder', run: () => navigate(tb, d.path) })) }
}

/** FilePilot's Quick commands: the commands you starred in the palette. */
function quickCommands() {
  const items: MenuItem[] = settings.pinned
    .map((id) => commands.find((c) => c.id === id))
    .filter((c): c is Command => !!c?.label)
    .map((c) => ({ label: t(c.label!), hint: keysOf(c)[0], run: c.run }))
  if (!items.length) {
    toast(t('noQuickCommands'))
    return
  }
  app.menu = { x: innerWidth / 2 - 150, y: 90, items }
}

async function saveLayout() {
  const name = (await prompt(t('saveLayout'), layouts.length ? '' : t('layout')))?.trim()
  if (!name) return
  const i = layouts.findIndex((l) => l.name === name)
  if (i >= 0 && !(await confirmBox(t('overwriteLayout', { name })))) return
  const l = currentLayout(name)
  if (i >= 0) layouts[i] = l
  else layouts.push(l)
  toast(t('layoutSaved', { name }))
}

function layoutsMenu() {
  const items: MenuItem[] = layouts.map((l) => ({ label: l.name, icon: 'layout', hint: `${l.paneCount}×`, run: () => applyLayout(l) }))
  if (items.length) items.push('sep')
  items.push({ label: t('saveLayout') + '…', icon: 'plus', run: saveLayout })
  if (layouts.length) {
    items.push({ label: t('deleteLayout'), icon: 'trash', items: layouts.map((l, i) => ({ label: l.name, danger: true, run: () => layouts.splice(i, 1) })) })
  }
  app.menu = { x: innerWidth / 2 - 150, y: 90, items }
}

function toggleFocused(tb: Tab) {
  const f = tb.focus
  if (!f) return
  const s = new Set(tb.selected)
  if (!s.delete(f)) s.add(f)
  tb.selected = s
  tb.anchor = f
}

/** Fold every group of the current grouping (or unfold them all). */
export function collapseGroups(tb: Tab, fold: boolean) {
  const g = groupFn(groupOf(tb))
  tb.collapsed = fold && g ? new Set(tb.sorted.map((e) => g(e).label)) : new Set()
}

async function toggleFullscreen() {
  const w = getCurrentWindow()
  w.setFullscreen(!(await w.isFullscreen())).catch(errToast)
}

export function duplicate(tb: Tab) {
  if (tb.path !== DRIVES && !tb.searchActive) transfer('copy', targets(tb), tb.path)
}

/** Explorer's own context menu for the selection (`background`: for the folder's empty space),
 *  at a client point in CSS px. Windows only. */
export function nativeMenu(tb: Tab, x: number, y: number, extended = false, background = false) {
  const p = background ? [tb.path] : targets(tb)
  if (!p.length || !isWin || tb.path === TRASH) return
  const r = window.devicePixelRatio || 1
  api.shellMenu(p, Math.round(x * r), Math.round(y * r), extended, background).catch(errToast)
}

function nativeMenuAtFocus() {
  const b = document.querySelector('.item.focus, .tile.focus')?.getBoundingClientRect()
  nativeMenu(tab(), b ? b.left + 40 : 200, b ? b.bottom : 200)
}

function toOther(kind: 'copy' | 'move') {
  if (tab().path === TRASH) return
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

/** "Label (Ctrl+X)" for a tooltip, or just the label when the command has no key. */
export const withKey = (label: string, id: string) => {
  const k = shortcutFor(id)
  return k ? `${label} (${k})` : label
}

function isPrintable(e: KeyboardEvent) {
  if (e.ctrlKey || e.altKey || e.metaKey) return false
  return e.key.length === 1 ? e.key !== ' ' : /[^\x00-\x7F]/.test(e.key)
}

/** Global keyboard handler (installed by App). */
// WebView2 browser shortcuts that would reload or print the app
const BROWSER_KEYS = new Set(['F5', 'Ctrl+R', 'Ctrl+Shift+R', 'Ctrl+F5', 'Ctrl+P', 'Ctrl+F', 'Ctrl+G', 'Ctrl+U', 'Ctrl+J', 'F3', 'F7', 'Ctrl+S', 'Ctrl+O', 'Ctrl+N', 'Ctrl+=', 'Ctrl+-', 'Ctrl+0', 'Ctrl+Shift+='])

export function handleKey(e: KeyboardEvent) {
  if (BROWSER_KEYS.has(keyString(e))) e.preventDefault()
  if (app.dialog || app.palette || app.settingsOpen || app.bulkRename) return
  if (app.menu) return // ContextMenu handles its own keys
  if (app.viewPopup) {
    // ViewPopup handles its own keys; only the view shortcuts (Ctrl+Shift+1…6) still apply
    const cmd = keyMap().get(keyString(e))
    if (cmd?.id.startsWith('view')) {
      e.preventDefault()
      cmd.run()
    }
    return
  }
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

  if (listNav(e, tab()) || (settings.vimKeys && vimKey(e))) {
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
    // The pane the key was typed in, not just the last one clicked
    const p = el?.closest?.<HTMLElement>('.pane')?.dataset.pane
    ui.focusFilter[p ? Number(p) : app.activePane](e.key)
  } else if (e.key === 'Escape') {
    const t = tab()
    if (t.searchActive) stopSearch(t)
    else if (t.filter) t.filter = ''
    else t.selected = new Set()
  }
}

let lastG = 0

/** Optional Vim-style keys (Settings). Letters come from e.code so they work on the Khmer layout. */
function vimKey(e: KeyboardEvent) {
  if (e.ctrlKey || e.altKey || e.metaKey || !e.code.startsWith('Key') && e.code !== 'Slash') return false
  const t = tab()
  const nav = (key: string) => listNav({ key, shiftKey: e.shiftKey, ctrlKey: false, altKey: false } as KeyboardEvent, t)
  const grid = gridInfo.cols[app.activePane] > 1
  switch (e.code) {
    case 'KeyJ': return nav('ArrowDown')
    case 'KeyK': return nav('ArrowUp')
    case 'KeyH':
      if (grid) return nav('ArrowLeft')
      goUp(t)
      return true
    case 'KeyL': {
      if (grid) return nav('ArrowRight')
      const f = t.view.find((x) => x.path === t.focus)
      if (f?.isDir) openEntry(t, f)
      return true
    }
    case 'KeyG':
      if (e.shiftKey) return nav('End')
      if (Date.now() - lastG < 600) {
        lastG = 0
        return nav('Home')
      }
      lastG = Date.now()
      return true
    case 'KeyY': copyToClipboard(t, 'copy'); return true
    case 'KeyP': paste(t); return true
    case 'KeyI': startRename(t); return true
    case 'Slash': ui.focusFilter[app.activePane](); return true
  }
  return false
}

/** Arrow keys, Home/End, PageUp/Down, Enter. Returns true if handled. */
function listNav(e: KeyboardEvent, t: Tab) {
  if (e.altKey) return false
  const v = t.view
  if (!v.length) return false
  const cols = Math.max(1, gridInfo.cols[app.activePane])
  const page = Math.max(1, gridInfo.pageRows[app.activePane] - 1) * cols
  let i = v.findIndex((x) => x.path === t.focus)
  // Tree view: → opens a folder (or steps into it), ← closes it (or goes to its parent row); with Shift: all
  if (viewOf(t) === 'tree' && cols === 1 && !e.ctrlKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
    const cur = v[i]
    if (e.shiftKey) treeAll(t, e.key === 'ArrowRight')
    else if (!cur) return false
    else if (e.key === 'ArrowRight') {
      if (cur.isDir && t.treeOpen.has(cur.path)) {
        const next = v[i + 1]
        if (next && isInside(next.path, cur.path)) selectOnly(t, next.path)
      } else toggleTree(t, cur, true)
    } else if (cur.isDir && t.treeOpen.has(cur.path)) toggleTree(t, cur, false)
    else {
      const up = parent(cur.path)
      if (up && !samePath(up, t.path)) selectOnly(t, up)
    }
    t.scrollToFocus++
    return true
  }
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
  const next = v[Math.max(0, Math.min(v.length - 1, (i < 0 ? 0 : i + d)))]
  if (e.shiftKey) selectRange(t, next.path)
  else if (e.ctrlKey) t.focus = next.path
  else selectOnly(t, next.path)
  t.scrollToFocus++
  return true
}

/** FileList reports its geometry here so keyboard paging works per pane. */
export const gridInfo = { cols: [1, 1, 1, 1], pageRows: [20, 20, 20, 20] }

export function runCommand(id: string) {
  commands.find((c) => c.id === id)?.run()
}

/** A menu item that runs an existing command, with its label and shortcut. */
export function commandItem(id: string, icon?: GlyphName, checked?: () => boolean): Exclude<MenuItem, 'sep'> {
  const c = commands.find((x) => x.id === id)!
  // deferred: a command that opens its own menu (Layouts…) would land in this one while it closes
  return { label: t(c.label!), icon, checked, hint: shortcutFor(id), run: () => setTimeout(c.run) }
}

/** ☰ main menu: existing commands with their shortcuts, opened under the clicked button. */
export function mainMenu(e: MouseEvent) {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
  const item = commandItem
  app.menu = { x: r.left, y: r.bottom, items: [
    item('palette', 'search'),
    'sep',
    item('toggleDual', 'split', () => settings.paneCount > 1),
    ...[1, 2, 3, 4].map((n) => item('layout' + n, 'layout', () => settings.paneCount === n)),
    item('splitRight', 'split'),
    item('splitDown', 'layout'),
    item('evenPanes'),
    ...(settings.paneCount > 1 ? [item('closePane', 'close')] : []),
    item('layouts', 'layout'),
    'sep',
    item('toggleSidebar', 'sidebar', () => settings.sidebar),
    item('togglePreview', 'preview', () => settings.preview),
    item('toggleHidden', 'eye', () => settings.showHidden),
    'sep',
    item('switchLang', 'globe'),
    item('settings', 'gear'),
  ] }
}

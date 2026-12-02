import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { api, type ConflictPolicy, type Drive, type Entry, type JobDone, type JobProgress, type Place, type DirSize } from './api'
import { DRIVES, TRASH, basename, driveOf, driveTitle, isInside, join, parent, samePath } from './paths'
import { collator, kindOf, makeMatcher, type Kind } from './format'
import { i18n, t, type Key, type Lang } from './i18n.svelte'
import type { GlyphName } from './components/Glyph.svelte'
import { dock, isLeaf, type Dock, type Split } from './layout'

// ------------------------------------------------------------------ persistence

function load<T>(key: string, def: T): T {
  try {
    const v = localStorage.getItem(key)
    return v ? { ...def, ...JSON.parse(v) } : def
  } catch {
    return def
  }
}
function loadArr<T>(key: string): T[] {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? '[]')
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
}

export type SortKey = 'name' | 'size' | 'modified' | 'created' | 'type' | 'location'
export type ViewMode = 'details' | 'grid' | 'list' | 'tree'
export type GroupBy = 'none' | 'type' | 'date' | 'name' | 'size' | 'created'
export type Theme = 'dark' | 'light' | 'system' | 'midnight' | 'slate' | 'sepia'
export const THEMES: Theme[] = ['dark', 'light', 'system', 'midnight', 'slate', 'sepia']
const LIGHT_THEMES = new Set<Theme>(['light', 'sepia'])
export const MAX_PANES = 4

export { isLeaf, type Split } from './layout'
/** Panes whose tab row runs along the window's top edge, left to right. */
export const topPanes = (s: Split): number[] => (isLeaf(s) ? [s.pane] : s.dir === 'col' ? topPanes(s.kids[0]) : s.kids.flatMap(topPanes))

/** The classic layouts: 1, 2 or 3 side by side, 4 = 2×2 */
export function presetSplit(n: number): Split {
  if (n <= 1) return { pane: 0 }
  if (n === 4) {
    const row = (a: number): Split => ({ dir: 'row', kids: [{ pane: a }, { pane: a + 1 }], sizes: [1, 1] })
    return { dir: 'col', kids: [row(0), row(2)], sizes: [1, 1] }
  }
  return { dir: 'row', kids: Array.from({ length: n }, (_, i) => ({ pane: i })), sizes: Array(n).fill(1) }
}

const leavesOf = (s: Split): number[] => (isLeaf(s) ? [s.pane] : s.kids.flatMap(leavesOf))

const defaultSettings = {
  lang: 'en' as Lang,
  theme: 'dark' as Theme,
  accent: '', // '' = the theme's own accent
  showHidden: false,
  paneCount: 1,
  split: null as Split | null,
  groupBy: 'none' as GroupBy,
  /** Closed sidebar groups: 'recents' | 'bookmarks' | 'storage' | 'places' */
  sideClosed: [] as string[],
  nativeIcons: true,
  /** Windows' own right-click items appended to Folio's file list menus */
  shellItems: true,
  vimKeys: false,
  rowSpacing: 0, // extra row height steps; rows never get shorter than the Khmer-safe default
  altRows: false,
  dimInactive: true,
  showExt: true,
  showFiles: true,
  showFolders: true,
  checkboxes: false,
  previewLines: false,
  previewWrap: true,
  previewFont: 1, // text size in the preview pane, as a factor
  /** Command ids pinned to Quick commands (Ctrl+Shift+Q) */
  pinned: [] as string[],
  /** Shortcut overrides by command id; a command missing here uses its default keys. */
  keys: {} as Record<string, string[]>,
  preview: false,
  sidebar: true,
  view: 'details' as ViewMode,
  /** Default sort and zoom for folders without a remembered view */
  sortKey: 'name' as SortKey,
  sortDir: 1 as 1 | -1,
  zoom: 1,
  askTrash: false,
  fontSize: 13,
  dirOrder: 'first' as 'first' | 'last' | 'mixed', // folders first, files first, or mixed
  sidebarWidth: 220,
  previewWidth: 340,
  cols: { modified: 150, type: 120, size: 90, location: 260, dirs: 80, files: 80 },
}
export type Settings = typeof defaultSettings

function loadSettings(): Settings {
  const s = load('folio.settings', defaultSettings) as Settings & { dual?: boolean; foldersFirst?: boolean; tree?: boolean }
  delete s.tree
  s.cols = { ...defaultSettings.cols, ...s.cols } // load() merges one level deep; new columns need widths
  if (s.foldersFirst === false && s.dirOrder === 'first') s.dirOrder = 'mixed' // older "folders first" checkbox
  delete s.foldersFirst
  if (s.dual && s.paneCount < 2) s.paneCount = 2 // settings saved before multi-pane layouts
  delete s.dual
  if (!THEMES.includes(s.theme)) s.theme = 'dark'
  s.paneCount = Math.max(1, Math.min(MAX_PANES, s.paneCount))
  // the split tree must hold exactly panes 0..n-1
  const leaves = s.split ? leavesOf(s.split).sort((a, b) => a - b) : []
  if (leaves.length !== s.paneCount || leaves.some((p, i) => p !== i)) s.split = presetSplit(s.paneCount)
  return s
}

export const settings: Settings = $state(loadSettings())
export const bookmarks: { name: string; path: string }[] = $state(loadArr('folio.bookmarks'))
export const recent: string[] = $state(loadArr('folio.recent'))
/** A folder's remembered view (FilePilot's "folder view"); `sub` = also for its subfolders */
export type FolderView = { sortKey: SortKey; sortDir: 1 | -1; view: ViewMode; groupBy: GroupBy; sub: boolean }
export const folderViews: Record<string, FolderView> = $state(load('folio.views', {} as Record<string, FolderView>))

export type Layout = {
  name: string
  paneCount: number
  activePane: number
  panes: { active: number; tabs: string[] }[]
  sidebar: boolean
  preview: boolean
  sidebarWidth: number
  previewWidth: number
  split?: Split | null
}
/** Saved window layouts (FilePilot's Layouts): panes, tabs, sidebar and preview */
export const layouts: Layout[] = $state(loadArr('folio.layouts'))
/** Folder visits for ranking recents (frecency): lowercased path -> count and last visit */
export const visits: Record<string, { n: number; t: number }> = $state(load('folio.visits', {} as Record<string, { n: number; t: number }>))
/** Content zoom per folder (like FilePilot): lowercased path -> scale. Missing = 1. */
export const zooms: Record<string, number> = $state(load('folio.zoom', {} as Record<string, number>))
// zoom is only saved with a remembered view now: entries kept for other folders (older builds) are dropped
for (const k of Object.keys(zooms)) if (!folderViews[k]) delete zooms[k]

/** Extra windows (Ctrl+N) open with ?path=…; they never save settings or the session over the main window's. */
export const SECONDARY = new URLSearchParams(location.search).has('path')
const persist = (key: string, value: unknown) => {
  const json = JSON.stringify(value) // read everything so the effect tracks it
  if (!SECONDARY) localStorage.setItem(key, json)
}

$effect.root(() => {
  $effect(() => {
    persist('folio.settings', settings)
    i18n.lang = settings.lang
    document.documentElement.lang = settings.lang
  })
  // bookmarks are shared by every window
  $effect(() => localStorage.setItem('folio.bookmarks', JSON.stringify(bookmarks)))
  $effect(() => persist('folio.recent', recent))
  $effect(() => persist('folio.zoom', zooms))
  $effect(() => persist('folio.visits', visits))
  $effect(() => persist('folio.layouts', layouts))
  $effect(() => persist('folio.views', folderViews))
  $effect(() => {
    const root = document.documentElement
    const th = settings.theme === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : settings.theme
    root.dataset.theme = th
    root.dataset.scheme = LIGHT_THEMES.has(th) ? 'light' : 'dark'
    root.style.setProperty('--fs', settings.fontSize + 'px')
    if (settings.accent) {
      root.style.setProperty('--accent', settings.accent)
      root.dataset.accent = ''
    } else {
      root.style.removeProperty('--accent')
      delete root.dataset.accent
    }
  })
})

// ------------------------------------------------------------------ tabs & panes

let uidN = 0
const uid = () => `tab${++uidN}-${Date.now().toString(36)}`

/** Key for the file type filter: the extension, or "/" for folders. */
export const typeKey = (e: Entry) => (e.isDir ? '/' : e.ext)

/** Hidden items show only with the "show hidden" setting */
const notHidden = (e: Entry) => settings.showHidden || !e.hidden

export class Tab {
  id = uid()
  path = $state(DRIVES)
  history: string[] = []
  hIndex = -1
  canBack = $state(false)
  canFwd = $state(false)
  entries: Entry[] = $state.raw([])
  loading = $state(false)
  error = $state('')
  selected: Set<string> = $state.raw(new Set())
  focus: string | null = $state(null)
  anchor: string | null = null
  sortKey: SortKey = $state(settings.sortKey)
  sortDir: 1 | -1 = $state(settings.sortDir)
  filter = $state('')
  searchActive = $state(false)
  searchQuery = $state('')
  searchRunning = $state(false)
  searchTruncated = $state(false)
  searchResults: Entry[] = $state.raw([])
  searchId = 0
  dirSizes: Map<string, Omit<DirSize, 'path'>> = $state.raw(new Map())
  /** The folder whose sizes this tab has a run for; '' = none yet (the file list starts one when it shows the tab) */
  sizedFor = $state('')
  space: { free: number; total: number } | null = $state(null)
  renaming: string | null = $state(null)
  /** Per-tab view / grouping (set when the folder has a remembered view); null = the global setting */
  viewMode: ViewMode | null = $state(null)
  groupOverride: GroupBy | null = $state(null)
  /** Zoom changed in a folder without a remembered view: unsaved, like viewMode; null = the default */
  zoom: number | null = $state(null)
  /** Key of the folderViews entry this tab follows, if any */
  remembered: string | null = $state(null)
  /** Tree view: expanded folder -> its children */
  treeOpen: Map<string, Entry[]> = $state.raw(new Map())
  /** File types hidden with the type filter (Alt+T): extension, or "/" for folders */
  hiddenTypes: Set<string> = $state.raw(new Set())
  /** Group labels folded away in this tab (Group by) */
  collapsed: Set<string> = $state.raw(new Set())
  scrollTop = 0
  scrollToFocus = $state(0)
  navSeq = 0

  title = $derived(this.path === DRIVES ? t('thisPC') : this.path === TRASH ? t('recycleBin') : basename(this.path))

  /** Every visible entry in display order, including those in collapsed groups */
  sorted: Entry[] = $derived.by(() => {
    const src = this.searchActive ? this.searchResults : this.entries
    const m = makeMatcher(this.searchActive ? '' : this.filter)
    const files = settings.showFiles
    const dirs = settings.showFolders
    const hiddenTypes = this.hiddenTypes
    const keep = (e: Entry) => notHidden(e) && (e.isDir ? dirs : files) && !hiddenTypes.has(typeKey(e))
    const k = this.sortKey
    const d = this.sortDir
    const sizes = this.dirSizes
    const order = settings.dirOrder
    const sz = (e: Entry) => (e.isDir ? (sizes.get(e.path)?.size ?? -1) : e.size)
    const tree = viewOf(this) === 'tree' && !this.searchActive
    const drives = this.path === DRIVES
    const group = drives || tree ? null : groupFn(groupOf(this))
    const arrange = (items: Entry[]) =>
      items.filter(keep).sort((a, b) => {
        if (group) {
          const g = group(a).rank - group(b).rank
          if (g) return g
        }
        if (order !== 'mixed' && a.isDir !== b.isDir) return (a.isDir ? -1 : 1) * (order === 'first' ? 1 : -1)
        let r = 0
        switch (k) {
          case 'size': r = sz(a) - sz(b); break
          case 'modified': r = a.modified - b.modified; break
          case 'created': r = a.created - b.created; break
          case 'type': r = collator.compare(a.ext, b.ext); break
          case 'location': r = collator.compare(a.origin ?? a.path, b.origin ?? b.path); break
        }
        // This PC: drives keep letter order (Explorer, File Pilot) though they show volume names
        if (r === 0) r = drives ? collator.compare(a.path, b.path) : collator.compare(a.name, b.name)
        return r * d
      })
    const list = arrange(src.filter((e) => !m || m(e.name)))
    if (!tree || !this.treeOpen.size) return list
    // Tree view: expanded folders' children follow them, sorted the same way
    const out: Entry[] = []
    const walk = (items: Entry[]) => {
      for (const e of items) {
        out.push(e)
        const kids = this.treeOpen.get(e.path)
        if (kids) walk(arrange(kids))
      }
    }
    walk(list)
    return out
  })

  /** What keyboard navigation and actions see: `sorted` minus collapsed groups */
  view: Entry[] = $derived.by(() => {
    const group = this.collapsed.size && this.path !== DRIVES ? groupFn(groupOf(this)) : null
    return group ? this.sorted.filter((e) => !this.collapsed.has(group(e).label)) : this.sorted
  })

  /** Footer counts: shown (`sorted`, so collapsing a group doesn't change them) and before any filtering (hidden items stay out: a display setting) */
  counts = $derived.by(() => {
    const n = (list: Entry[]) => {
      let d = 0
      for (const e of list) if (e.isDir) d++
      return [d, list.length - d]
    }
    const [dirs, files] = n(this.sorted)
    const [dirsAll, filesAll] = n((this.searchActive ? this.searchResults : this.entries).filter(notHidden))
    return { dirs, files, dirsAll, filesAll }
  })
}

export class Pane {
  tabs: Tab[] = $state([])
  active = $state(0)
  get tab(): Tab {
    return this.tabs[Math.min(this.active, this.tabs.length - 1)]
  }
}

export const panes = Array.from({ length: MAX_PANES }, () => new Pane())

export const app = $state({
  activePane: 0,
  palette: false,
  paletteText: '',
  settingsOpen: false,
  bulkRename: null as null | string[],
  /** search: the root menu gets a search row (file list menus only) */
  /** `up`: y is the anchor's top edge and the menu opens above it */
  /** `onclose`: runs once the menu is gone, however it closed */
  /** `placeholder`: the search box's text, when the menu is searchable */
  menu: null as null | { x: number; y: number; items: MenuItem[]; search?: boolean; placeholder?: string; up?: boolean; onclose?: () => void },
  dialog: null as null | DialogState,
  drag: null as null | { paths: string[]; x: number; y: number; target: string | null; copy: boolean },
  /** Flash jump: hint label -> item, and the letters typed so far */
  flash: null as null | { hints: Map<string, { pane: number; path: string }>; typed: string },
  /** the view / zoom popup above the active pane's view button; 'peek': opened by Ctrl+wheel, closes by itself */
  viewPopup: false as boolean | 'peek',
  /** bumped on every Ctrl+wheel zoom, so a peeking view popup stays open while the wheel turns */
  zoomTick: 0,
  /** a pane being dragged by its grip: where it would land (`dst` null while over no other pane) */
  paneDrag: null as null | { src: number; dst: number | null; where: Dock },
  /** window is fullscreen (kept by WindowControls): no maximise button, no drag regions */
  fullscreen: false,
})

export type MenuItem =
  | {
      label: string
      hint?: string
      icon?: GlyphName
      /** image URL shown in place of `icon` (Windows shell item icons) */
      img?: string
      /** shown greyed, can't be highlighted or chosen ("Loading…") */
      disabled?: boolean
      run?: () => void
      danger?: boolean
      /** a function keeps the check mark live while the menu stays open */
      checked?: boolean | (() => boolean)
      /** don't close the menu when chosen (toggles) */
      keep?: boolean
      items?: MenuItem[]
    }
  | 'sep'

export const sys = $state({ drives: [] as Drive[], places: [] as Place[] })
export const clipboard = $state({ mode: 'copy' as 'copy' | 'cut', paths: [] as string[] })
export const jobs: Record<number, JobProgress> = $state({})
export const toasts: { id: number; text: string; kind: 'info' | 'error' }[] = $state([])
export const closedTabs: string[] = []

export const activePane = () => panes[app.activePane]
export const activeTab = () => activePane().tab
/** The next visible pane: the target of "copy / move to other pane". */
export const otherPane = () => panes[(app.activePane + 1) % Math.max(1, settings.paneCount)]
export const allTabs = () => panes.flatMap((p) => p.tabs)

// UI hooks registered by components (focus etc.)
export const ui = {
  focusList: panes.map(() => () => {}) as (() => void)[],
  focusFilter: panes.map(() => (_?: string) => {}) as ((initial?: string) => void)[],
  editAddress: panes.map(() => () => {}) as (() => void)[],
  /** Entries currently on screen in each pane (for flash jump) */
  visible: panes.map(() => () => [] as Entry[]) as (() => Entry[])[],
  /** Entries each pane has rendered, overscan rows included (for the thumbnail cache) */
  rendered: panes.map(() => () => [] as Entry[]) as (() => Entry[])[],
  fitColumns: panes.map(() => () => {}) as (() => void)[],
  focusSideFilter: () => {},
}

// ------------------------------------------------------------------ toasts & dialogs

let toastN = 0
export function toast(text: string, kind: 'info' | 'error' = 'info') {
  const id = ++toastN
  toasts.push({ id, text, kind })
  setTimeout(() => {
    const i = toasts.findIndex((x) => x.id === id)
    if (i >= 0) toasts.splice(i, 1)
  }, kind === 'error' ? 6000 : 2500)
}

export type DialogState =
  | { kind: 'prompt'; title: string; value: string; selectBase: boolean; resolve: (v: string | null) => void }
  | { kind: 'confirm'; title: string; danger: boolean; resolve: (v: boolean) => void }
  | { kind: 'conflict'; title: string; names: string[]; resolve: (v: ConflictPolicy | null) => void }
  | { kind: 'props'; entry: Entry; resolve: (v: null) => void }

export function prompt(title: string, value = '', selectBase = true) {
  return new Promise<string | null>((resolve) => (app.dialog = { kind: 'prompt', title, value, selectBase, resolve }))
}
export function confirmBox(title: string, danger = false) {
  return new Promise<boolean>((resolve) => (app.dialog = { kind: 'confirm', title, danger, resolve }))
}
export function askConflict(names: string[]) {
  return new Promise<ConflictPolicy | null>(
    (resolve) => (app.dialog = { kind: 'conflict', title: t('conflictTitle', { n: names.length }), names, resolve }),
  )
}
export function showProps(entry: Entry) {
  app.dialog = { kind: 'props', entry, resolve: () => {} }
}

const errText = (e: unknown) => (typeof e === 'string' ? e : (e as Error)?.message ?? String(e))

// ------------------------------------------------------------------ navigation

function driveEntry(d: Drive): Entry {
  return { name: driveTitle(d), path: d.path, isDir: true, isLink: false, hidden: false, readonly: false, size: d.total, modified: 0, created: 0, ext: '' }
}

export async function loadDrives() {
  try {
    sys.drives = await api.getDrives()
  } catch (e) {
    toast(errText(e), 'error')
  }
}

export async function navigate(tab: Tab, path: string, opts: { push?: boolean; select?: string | null } = {}) {
  const push = opts.push ?? true
  const seq = ++tab.navSeq
  if (tab.searchActive) stopSearch(tab)
  tab.loading = true
  try {
    let entries: Entry[]
    if (path === DRIVES) {
      await loadDrives()
      entries = sys.drives.map(driveEntry)
    } else if (path === TRASH) {
      entries = await binEntries()
    } else {
      entries = await api.listDir(path)
    }
    if (seq !== tab.navSeq) return
    const changed = !samePath(tab.path, path)
    tab.entries = entries
    tab.path = path
    tab.error = ''
    tab.filter = ''
    if (push && changed) {
      tab.history = tab.history.slice(0, tab.hIndex + 1)
      tab.history.push(path)
      tab.hIndex = tab.history.length - 1
    }
    tab.canBack = tab.hIndex > 0
    tab.canFwd = tab.hIndex < tab.history.length - 1
    tab.dirSizes = new Map()
    tab.sizedFor = ''
    if (changed) {
      tab.collapsed = new Set()
      tab.hiddenTypes = new Set()
      tab.treeOpen = new Map()
      applyFolderView(tab, path)
    }
    const sel = opts.select ?? null
    tab.selected = sel ? new Set([sel]) : new Set()
    tab.focus = sel ?? tab.view[0]?.path ?? null
    tab.anchor = sel
    tab.scrollTop = 0
    tab.scrollToFocus++
    tab.space = null
    if (path !== DRIVES && path !== TRASH) {
      addRecent(path)
      api.watch(tab.id, path).catch(() => {})
      api.diskSpace(path).then((s) => (tab.space = s)).catch(() => {})
    } else {
      api.unwatch(tab.id).catch(() => {})
    }
    saveSession()
    updateTitle()
  } catch (e) {
    if (seq !== tab.navSeq) return
    toast(errText(e), 'error')
    if (!tab.entries.length && tab.path === DRIVES && path !== DRIVES) tab.error = errText(e)
  } finally {
    if (seq === tab.navSeq) tab.loading = false
  }
}

export async function refresh(tab: Tab) {
  if (tab.searchActive) return
  const seq = ++tab.navSeq
  try {
    const entries =
      tab.path === DRIVES ? (await loadDrives(), sys.drives.map(driveEntry)) : tab.path === TRASH ? await binEntries() : await api.listDir(tab.path)
    if (seq !== tab.navSeq) return
    const had = new Set(tab.entries.map((e) => e.path))
    tab.entries = entries
    // a folder that just appeared gets its size too (the run restarts with every folder still unmeasured)
    if (entries.some((e) => e.isDir && !had.has(e.path))) calcSizes(tab, true)
    const all = [...entries]
    if (tab.treeOpen.size) {
      const open = new Map<string, Entry[]>()
      for (const dir of tab.treeOpen.keys()) {
        const kids = await api.listDir(dir).catch(() => null)
        if (kids) {
          open.set(dir, kids)
          all.push(...kids)
        }
      }
      if (seq !== tab.navSeq) return
      tab.treeOpen = open
    }
    const exists = new Set(all.map((e) => e.path))
    tab.selected = new Set([...tab.selected].filter((p) => exists.has(p)))
    if (tab.focus && !exists.has(tab.focus)) tab.focus = tab.selected.values().next().value ?? null
  } catch (e) {
    if (seq !== tab.navSeq) return
    // Folder vanished: go up to the nearest existing parent
    const up = parent(tab.path)
    if (up) navigate(tab, up, { push: false })
    else toast(errText(e), 'error')
  }
}

export function refreshPath(path: string) {
  for (const tab of allTabs()) if (samePath(tab.path, path)) refresh(tab)
}

export function goBack(tab: Tab) {
  if (tab.hIndex <= 0) return
  const from = tab.path
  tab.hIndex--
  navigate(tab, tab.history[tab.hIndex], { push: false, select: childOf(tab.history[tab.hIndex], from) })
}
export function goForward(tab: Tab) {
  if (tab.hIndex >= tab.history.length - 1) return
  tab.hIndex++
  navigate(tab, tab.history[tab.hIndex], { push: false })
}
/** Jump to entry `i` of the tab's history (the ▾ history menu). */
export function goToHistory(tab: Tab, i: number) {
  if (i < 0 || i >= tab.history.length || i === tab.hIndex) return
  const from = tab.path
  tab.hIndex = i
  navigate(tab, tab.history[i], { push: false, select: childOf(tab.history[i], from) })
}
export function goUp(tab: Tab) {
  const p = parent(tab.path)
  if (p) navigate(tab, p, { select: tab.path })
}
/** When going back to an ancestor, select the folder we came out of. */
function childOf(dir: string, from: string) {
  let p: string | null = from
  while (p) {
    const up = parent(p)
    if (up && samePath(up, dir)) return p
    p = up
  }
  return null
}

export async function goToInput(tab: Tab, input: string) {
  const s = input.trim()
  if (!s) return
  try {
    const r = await api.resolvePath(s)
    await navigate(tab, r.dir, { select: r.select ? join(r.dir, r.select) : null })
  } catch (e) {
    toast(errText(e), 'error')
  }
}

export function openEntry(tab: Tab, e: Entry, where: 'here' | 'tab' | 'other' = 'here') {
  if (tab.path === TRASH) return // restore first
  if (!e.isDir) {
    api.open(e.path).catch((err) => toast(errText(err), 'error'))
    return
  }
  if (where === 'tab') addTab(panes.indexOf(paneOf(tab)), e.path, false)
  else if (where === 'other') {
    if (settings.paneCount < 2) setPaneCount(2)
    const i = panes.indexOf(paneOf(tab))
    const o = panes[(i + 1) % settings.paneCount]
    if (o.tabs.length) navigate(o.tab, e.path)
    else addTab(panes.indexOf(o), e.path)
  } else navigate(tab, e.path)
}

/** Show `n` panes side by side (4 = 2×2). New panes open at the active tab's folder. */
export function setPaneCount(n: number) {
  n = Math.max(1, Math.min(MAX_PANES, n))
  const from = activeTab()?.path ?? DRIVES
  for (let i = 0; i < n; i++) if (!panes[i].tabs.length) addTab(i, from)
  settings.paneCount = n
  settings.split = presetSplit(n)
  if (app.activePane >= n) app.activePane = 0
  saveSession()
  updateTitle()
}

/** Give pane i a single fresh tab at `path`. */
function resetPane(i: number, path: string) {
  for (const tab of panes[i].tabs) api.unwatch(tab.id).catch(() => {})
  panes[i].tabs.length = 0
  addTab(i, path)
}

/** Split the active pane: 'row' puts the new pane to the right, 'col' below. */
export function splitPane(dir: 'row' | 'col') {
  const n = settings.paneCount
  if (n >= MAX_PANES) {
    toast(t('maxPanes', { n: MAX_PANES }))
    return
  }
  const a = app.activePane
  resetPane(n, activeTab()?.path ?? DRIVES)
  const insert = (s: Split): Split => {
    if (isLeaf(s)) return s.pane === a ? { dir, kids: [s, { pane: n }], sizes: [1, 1] } : s
    const i = s.kids.findIndex((k) => isLeaf(k) && k.pane === a)
    if (i >= 0 && s.dir === dir) {
      const half = s.sizes[i] / 2
      return { dir, kids: s.kids.toSpliced(i + 1, 0, { pane: n }), sizes: s.sizes.toSpliced(i, 1, half, half) }
    }
    return { ...s, kids: s.kids.map(insert) }
  }
  settings.split = insert($state.snapshot(settings.split) ?? presetSplit(n))
  settings.paneCount = n + 1
  app.activePane = n
  saveSession()
  updateTitle()
}

/** Close pane `idx`; panes after it move down one slot so the panes stay 0..n-1. */
export function closePane(idx: number) {
  const n = settings.paneCount
  if (n <= 1) return
  for (const tab of panes[idx].tabs) {
    api.unwatch(tab.id).catch(() => {})
    closedTabs.push(tab.path)
  }
  for (let j = idx; j < n - 1; j++) {
    panes[j].tabs = [...panes[j + 1].tabs]
    panes[j].active = panes[j + 1].active
  }
  panes[n - 1].tabs = []
  const remove = (s: Split): Split | null => {
    if (isLeaf(s)) return s.pane === idx ? null : { pane: s.pane > idx ? s.pane - 1 : s.pane }
    const kids: Split[] = []
    const sizes: number[] = []
    s.kids.forEach((k, i) => {
      const r = remove(k)
      if (r) {
        kids.push(r)
        sizes.push(s.sizes[i])
      }
    })
    return kids.length === 0 ? null : kids.length === 1 ? kids[0] : { dir: s.dir, kids, sizes }
  }
  settings.split = remove($state.snapshot(settings.split) ?? presetSplit(n)) ?? { pane: 0 }
  settings.paneCount = n - 1
  if (app.activePane === idx) app.activePane = Math.max(0, idx - 1)
  else if (app.activePane > idx) app.activePane--
  saveSession()
  updateTitle()
}

/** Drag pane `src` onto pane `dst`: dock it beside `dst`, or swap the two (`center`). */
export function movePane(src: number, dst: number, where: Dock) {
  if (!settings.split || src === dst) return
  settings.split = dock($state.snapshot(settings.split) as Split, src, dst, where)
  app.activePane = src
  saveSession()
  updateTitle()
}

/** Make every split even (FilePilot's "even all panels"). */
export function evenPanes() {
  const even = (s: Split) => {
    if (isLeaf(s)) return
    s.sizes = s.kids.map(() => 1)
    s.kids.forEach(even)
  }
  if (settings.split) even(settings.split)
}

/** Move to the nearest pane in a direction, by on-screen position. */
export function selectPaneDir(dir: 'left' | 'right' | 'up' | 'down') {
  const rect = (i: number) => document.querySelector(`.pane[data-pane="${i}"]`)?.getBoundingClientRect()
  const from = rect(app.activePane)
  if (!from) return
  const cx = from.left + from.width / 2
  const cy = from.top + from.height / 2
  let best = -1
  let bestD = Infinity
  for (let i = 0; i < settings.paneCount; i++) {
    const r = rect(i)
    if (!r || i === app.activePane) continue
    const x = r.left + r.width / 2
    const y = r.top + r.height / 2
    const ok = dir === 'left' ? x < cx - 1 : dir === 'right' ? x > cx + 1 : dir === 'up' ? y < cy - 1 : y > cy + 1
    const d = Math.hypot(x - cx, y - cy)
    if (ok && d < bestD) {
      best = i
      bestD = d
    }
  }
  if (best >= 0) {
    app.activePane = best
    ui.focusList[best]()
    updateTitle()
  }
}

export function paneOf(tab: Tab) {
  return panes.find((p) => p.tabs.includes(tab)) ?? panes[0]
}

export function addTab(paneIdx: number, path: string, activate = true) {
  const pane = panes[paneIdx]
  const tab = new Tab()
  const at = pane.tabs.length ? pane.active + 1 : 0
  pane.tabs.splice(at, 0, tab)
  if (activate || pane.tabs.length === 1) pane.active = at
  navigate(tab, path)
  return tab
}

export function closeTab(paneIdx: number, idx: number) {
  const pane = panes[paneIdx]
  // the last tab of one of several panes closes the pane (File Pilot); the only pane keeps a tab
  if (pane.tabs.length === 1 && settings.paneCount > 1) return closePane(paneIdx)
  const [tab] = pane.tabs.splice(idx, 1)
  if (tab) {
    api.unwatch(tab.id).catch(() => {})
    closedTabs.push(tab.path)
  }
  if (!pane.tabs.length) addTab(paneIdx, tab?.path ?? DRIVES)
  if (pane.active >= pane.tabs.length) pane.active = pane.tabs.length - 1
  else if (idx < pane.active) pane.active--
  saveSession()
  updateTitle()
}

/** Close the tabs of a pane for which `which(index)` is true; keeps at least one tab. */
export function closeTabs(paneIdx: number, which: (i: number) => boolean) {
  const pane = panes[paneIdx]
  const keep = pane.tab
  for (let i = pane.tabs.length - 1; i >= 0; i--) {
    if (!which(i)) continue
    const [tab] = pane.tabs.splice(i, 1)
    api.unwatch(tab.id).catch(() => {})
    closedTabs.push(tab.path)
  }
  if (!pane.tabs.length) addTab(paneIdx, sys.places.find((p) => p.key === 'home')?.path ?? DRIVES)
  const i = pane.tabs.indexOf(keep)
  pane.active = i >= 0 ? i : Math.min(pane.active, pane.tabs.length - 1)
  saveSession()
  updateTitle()
}

export function duplicateTab(paneIdx: number, idx: number) {
  const src = panes[paneIdx].tabs[idx]
  if (!src) return
  const tab = addTab(paneIdx, src.path)
  tab.sortKey = src.sortKey
  tab.sortDir = src.sortDir
}

export function shiftTab(paneIdx: number, d: number) {
  const pane = panes[paneIdx]
  const to = pane.active + d
  if (to >= 0 && to < pane.tabs.length) moveTab(paneIdx, pane.active, to)
}

export function reopenTab() {
  const p = closedTabs.pop()
  if (p) addTab(app.activePane, p)
}

export function selectTab(paneIdx: number, idx: number) {
  panes[paneIdx].active = Math.max(0, Math.min(idx, panes[paneIdx].tabs.length - 1))
  app.activePane = paneIdx
  saveSession()
  updateTitle()
}

export function moveTab(paneIdx: number, from: number, to: number) {
  const pane = panes[paneIdx]
  const [tab] = pane.tabs.splice(from, 1)
  pane.tabs.splice(to, 0, tab)
  pane.active = to
  saveSession()
}

function addRecent(path: string) {
  const i = recent.findIndex((p) => samePath(p, path))
  if (i >= 0) recent.splice(i, 1)
  recent.unshift(path)
  const k = path.toLowerCase()
  visits[k] = { n: (visits[k]?.n ?? 0) + 1, t: Date.now() }
  for (const old of recent.splice(40)) delete visits[old.toLowerCase()]
}

export function removeRecent(path: string) {
  const i = recent.findIndex((p) => samePath(p, path))
  if (i >= 0) recent.splice(i, 1)
  delete visits[path.toLowerCase()]
}

/** Recent folders ranked like FilePilot: often *and* lately visited first (half-life one week). */
export function rankedRecents() {
  const now = Date.now()
  const score = (p: string) => {
    const v = visits[p.toLowerCase()]
    return v ? v.n * Math.pow(0.5, (now - v.t) / (7 * DAY)) : 0
  }
  return [...recent].sort((a, b) => score(b) - score(a))
}

export function currentLayout(name: string): Layout {
  return {
    name,
    paneCount: settings.paneCount,
    activePane: app.activePane,
    panes: panes.map((p) => ({ active: p.active, tabs: p.tabs.map((t) => t.path) })),
    sidebar: settings.sidebar,
    preview: settings.preview,
    sidebarWidth: settings.sidebarWidth,
    previewWidth: settings.previewWidth,
    split: $state.snapshot(settings.split),
  }
}

/** Replace every pane's tabs with the layout's. */
export function applyLayout(l: Layout) {
  panes.forEach((pane, i) => {
    for (const tab of pane.tabs) api.unwatch(tab.id).catch(() => {})
    pane.tabs.length = 0
    const paths = l.panes[i]?.tabs ?? []
    for (const p of paths) addTab(i, p, false)
    pane.active = Math.min(l.panes[i]?.active ?? 0, Math.max(0, pane.tabs.length - 1))
  })
  settings.sidebar = l.sidebar
  settings.preview = l.preview
  settings.sidebarWidth = l.sidebarWidth
  settings.previewWidth = l.previewWidth
  setPaneCount(l.paneCount)
  if (l.split && leavesOf(l.split).length === settings.paneCount) settings.split = l.split
  app.activePane = Math.min(l.activePane, settings.paneCount - 1)
  saveSession()
  updateTitle()
}

function saveSession() {
  if (SECONDARY) return
  const data = {
    activePane: app.activePane,
    panes: panes.map((p) => ({ active: p.active, tabs: p.tabs.map((t) => t.path) })),
  }
  localStorage.setItem('folio.session', JSON.stringify(data))
}

export function updateTitle() {
  const tab = activeTab()
  if (tab) getCurrentWindow().setTitle(`${tab.title} — Folio`).catch(() => {})
}

// ------------------------------------------------------------------ selection

// Actions only ever apply to the explicit selection, never to the bare cursor,
// so a stray Delete after the selection vanished can't hit an unrelated item.
export function targets(tab: Tab): string[] {
  return tab.view.filter((e) => tab.selected.has(e.path)).map((e) => e.path)
}
export function targetEntries(tab: Tab): Entry[] {
  return tab.view.filter((e) => tab.selected.has(e.path))
}
export function selectOnly(tab: Tab, path: string | null) {
  tab.selected = path ? new Set([path]) : new Set()
  tab.focus = path
  tab.anchor = path
}
export function selectAll(tab: Tab) {
  tab.selected = new Set(tab.view.map((e) => e.path))
}
export function invertSelection(tab: Tab) {
  tab.selected = new Set(tab.view.filter((e) => !tab.selected.has(e.path)).map((e) => e.path))
}
export function selectRange(tab: Tab, to: string, additive = false) {
  const v = tab.view
  const a = v.findIndex((e) => e.path === (tab.anchor ?? to))
  const b = v.findIndex((e) => e.path === to)
  if (a < 0 || b < 0) return selectOnly(tab, to)
  const [lo, hi] = a < b ? [a, b] : [b, a]
  const s = additive ? new Set(tab.selected) : new Set<string>()
  for (let i = lo; i <= hi; i++) s.add(v[i].path)
  tab.selected = s
  tab.focus = to
}

// ------------------------------------------------------------------ search & sizes

// Random base: ids must not collide across windows or a reload (the backend and its events are shared).
let searchSeq = Math.floor(Math.random() * 2 ** 52)

export async function startSearch(tab: Tab, query: string) {
  if (!query.trim() || tab.path === DRIVES) return
  tab.searchActive = true
  tab.searchQuery = query
  tab.searchResults = []
  tab.searchRunning = true
  tab.searchTruncated = false
  tab.selected = new Set()
  tab.focus = null
  // Set the id before starting: a tiny folder's results can arrive before the invoke returns.
  tab.searchId = ++searchSeq
  await api.searchStart(tab.searchId, tab.path, query, settings.showHidden)
}

export function stopSearch(tab: Tab) {
  if (tab.searchRunning) api.searchCancel(tab.searchId).catch(() => {})
  tab.searchActive = false
  tab.searchRunning = false
  tab.searchResults = []
  tab.searchQuery = ''
  tab.selected = new Set()
  tab.focus = tab.view[0]?.path ?? null
}

/** Folder sizes and counts for the tab's folder, in the background (always on, like File Pilot).
 *  `onlyNew`: only folders without a size yet (after a refresh found new ones), restarting the tab's run with every folder still unmeasured. */
export function calcSizes(tab: Tab, onlyNew = false) {
  tab.sizedFor = tab.path
  if (tab.path === DRIVES || tab.path === TRASH) return
  const dirs = tab.entries.filter((e) => e.isDir && !e.isLink && !(onlyNew && tab.dirSizes.has(e.path))).map((e) => e.path)
  if (dirs.length) api.dirSizesStart(tab.id, dirs).catch(() => {})
}

// ------------------------------------------------------------------ file operations

export function copyToClipboard(tab: Tab, mode: 'copy' | 'cut') {
  const paths = targets(tab)
  if (!paths.length || tab.path === TRASH) return
  clipboard.mode = mode
  clipboard.paths = paths
  toast(t(mode === 'copy' ? 'copied' : 'cutDone', { n: paths.length }))
}

export async function paste(tab: Tab) {
  if (!clipboard.paths.length || tab.path === DRIVES || tab.path === TRASH || tab.searchActive) return
  const paths = [...clipboard.paths]
  const mode = clipboard.mode
  const ok = await transfer(mode === 'cut' ? 'move' : 'copy', paths, tab.path)
  if (ok && mode === 'cut') clipboard.paths = []
}

export async function transfer(kind: 'copy' | 'move', paths: string[], dest: string) {
  if (!paths.length || dest === DRIVES || dest === TRASH) return false
  if (kind === 'move' && paths.every((p) => samePath(parent(p) ?? '', dest))) return false
  if (paths.some((p) => isInside(dest, p))) {
    toast(t('error') + ': ' + basename(dest), 'error')
    return false
  }
  try {
    let policy: ConflictPolicy = 'rename'
    const conflicts = await api.checkConflicts(paths, dest)
    if (conflicts.length) {
      const r = await askConflict(conflicts)
      if (!r) return false
      policy = r
    }
    await api.startJob(kind, paths, dest, policy)
    return true
  } catch (e) {
    toast(errText(e), 'error')
    return false
  }
}

/** Drag & drop / external drop. Same drive = move, otherwise copy (like Explorer). Ctrl forces copy. */
export function dropOn(dest: string, paths: string[], forceCopy: boolean, forceMove = false) {
  if (dest === DRIVES || !paths.length) return
  if (dest === TRASH) {
    // dropping on the Recycle Bin deletes (recoverably), like Explorer
    api.startJob('trash', paths).catch((e) => toast(errText(e), 'error'))
    return
  }
  const move = forceMove || (!forceCopy && paths.every((p) => driveOf(p) === driveOf(dest)))
  transfer(move ? 'move' : 'copy', paths, dest)
}

export async function deleteItems(tab: Tab, permanent: boolean) {
  const paths = targets(tab)
  if (!paths.length || tab.path === DRIVES) return
  if (tab.path === TRASH) return purgeItems(tab)
  if (permanent) {
    if (!(await confirmBox(t('confirmDelete', { n: paths.length }), true))) return
  } else if (settings.askTrash) {
    if (!(await confirmBox(t('confirmTrash', { n: paths.length })))) return
  }
  // Move focus to a neighbour so the cursor doesn't jump to the top
  const v = tab.view
  const idx = v.findIndex((e) => e.path === paths[paths.length - 1])
  const next = v.slice(idx + 1).find((e) => !paths.includes(e.path)) ?? v.slice(0, idx).reverse().find((e) => !paths.includes(e.path))
  try {
    await api.startJob(permanent ? 'delete' : 'trash', paths)
    selectOnly(tab, next?.path ?? null)
  } catch (e) {
    toast(errText(e), 'error')
  }
}

export async function newFolder(tab: Tab) {
  if (tab.path === DRIVES || tab.path === TRASH || tab.searchActive) return
  try {
    const p = await api.createFolder(tab.path, t('defaultFolder'))
    recordOp({ kind: 'create', path: p })
    await refresh(tab)
    selectOnly(tab, p)
    tab.scrollToFocus++
    tab.renaming = p
  } catch (e) {
    toast(errText(e), 'error')
  }
}

export async function newFile(tab: Tab) {
  if (tab.path === DRIVES || tab.path === TRASH || tab.searchActive) return
  try {
    const p = await api.createFile(tab.path, t('defaultFile'))
    recordOp({ kind: 'create', path: p })
    await refresh(tab)
    selectOnly(tab, p)
    tab.scrollToFocus++
    tab.renaming = p
  } catch (e) {
    toast(errText(e), 'error')
  }
}

export function startRename(tab: Tab) {
  if (tab.path === DRIVES || tab.path === TRASH) return
  const paths = targets(tab)
  if (paths.length > 1) app.bulkRename = paths
  else if (paths.length === 1) {
    tab.renaming = paths[0]
    tab.scrollToFocus++
  }
}

export async function commitRename(tab: Tab, path: string, newName: string) {
  tab.renaming = null
  const name = newName.trim()
  if (!name || name === basename(path)) return
  try {
    const np = await api.rename(path, name)
    recordOp({ kind: 'rename', pairs: [[path, np]] })
    await refresh(tab)
    if (tab.searchActive) {
      tab.searchResults = tab.searchResults.map((e) => (e.path === path ? { ...e, name, path: np } : e))
    }
    selectOnly(tab, np)
  } catch (e) {
    toast(errText(e), 'error')
  }
}

// ------------------------------------------------------------------ undo / redo

/** A finished file operation, as undo sees it. Paths are [before, after]; `trash` items carry when they went to the bin (ms). */
export type Op =
  | { kind: 'rename' | 'move'; pairs: [string, string][] }
  | { kind: 'copy'; made: string[] }
  | { kind: 'trash'; items: [string, number][] }
  | { kind: 'restore'; paths: string[] }
  | { kind: 'create'; path: string }

// Session only. Undoing never deletes for good: copies and new items go to the Recycle Bin, moves go back
// through the conflict prompt. Each undo does the inverse operation, whose own record lands on the other stack.
// Replaced (overwritten or merged) items are never recorded: undo can't tell them from what was there.
const undoStack: Op[] = []
const redoStack: Op[] = []
type Replay = { first: string; mode: 'undo' | 'redo'; names?: Map<string, string> }
/** Jobs started by undo / redo, recognised on job-done by their first source */
const replays: Replay[] = []
/** an undo / redo step is running: the next waits (key repeat must not overlap them) */
let stepping = false

/** Remember an operation: a new one (`mode` null) drops the redo history. */
export function recordOp(op: Op, mode: 'undo' | 'redo' | null = null) {
  if (mode === 'undo') redoStack.push(op)
  else {
    undoStack.push(op)
    if (!mode) redoStack.length = 0
  }
  if (undoStack.length > 50) undoStack.shift()
}

const dropReplay = (r: Replay) => {
  const i = replays.indexOf(r)
  if (i >= 0) replays.splice(i, 1)
}

async function jobUndo(d: JobDone) {
  const replay = replays.find((r) => d.sources.some((s) => samePath(s, r.first))) ?? null
  if (replay) dropReplay(replay)
  const mode = replay?.mode ?? null
  const done = d.done ?? []
  if (!done.length) return
  // a move back whose item got a "(2)" name on its way out takes its old name again, when that's free
  for (const pair of done) {
    const want = replay?.names?.get(pair[0].toLowerCase())
    if (want && want !== basename(pair[1])) pair[1] = await api.rename(pair[1], want).catch(() => pair[1])
  }
  if (d.kind === 'move') recordOp({ kind: 'move', pairs: done }, mode)
  else if (d.kind === 'copy') recordOp({ kind: 'copy', made: done.map((x) => x[1]) }, mode)
  else if (d.kind === 'trash') recordOp({ kind: 'trash', items: done.map(([p, at]) => [p, Number(at) || 0]) }, mode)
}

async function replayJob(kind: 'trash', paths: string[], mode: 'undo' | 'redo') {
  if (!paths.length) return
  const r: Replay = { first: paths[0], mode }
  replays.push(r)
  try {
    await api.startJob(kind, paths)
  } catch (e) {
    dropReplay(r) // never started: it must not claim someone else's job later
    throw e
  }
}

/** Do the inverse of `op`. */
async function revert(op: Op, mode: 'undo' | 'redo') {
  switch (op.kind) {
    case 'rename': {
      if (op.pairs.length === 1) {
        const [before, after] = op.pairs[0]
        const np = await api.rename(after, basename(before)) // refuses when the old name is taken again
        recordOp({ kind: 'rename', pairs: [[after, np]] }, mode)
      } else {
        // the paths each item really got ("(2)" when its old name is taken now), not the planned ones
        const r = await api.bulkRename(op.pairs.map(([b, a]) => ({ path: a, name: basename(b) })))
        if (r.done.length) recordOp({ kind: 'rename', pairs: r.done }, mode)
        if (r.errors.length) throw new Error(r.errors.slice(0, 3).join('\n'))
      }
      for (const [b] of op.pairs) refreshPath(parent(b) ?? b)
      return
    }
    case 'move': {
      // back to each item's old folder, through the usual conflict prompt
      const byDir = new Map<string, string[]>()
      for (const [b, a] of op.pairs) {
        const dir = parent(b)
        if (dir) byDir.set(dir, [...(byDir.get(dir) ?? []), a])
      }
      // lowercased current path -> the name it had before the move
      const names = new Map(op.pairs.map(([b, a]) => [a.toLowerCase(), basename(b)]))
      for (const [dir, items] of byDir) {
        const r: Replay = { first: items[0], mode, names }
        replays.push(r)
        if (!(await transfer('move', items, dir))) dropReplay(r)
      }
      return
    }
    case 'copy':
      return replayJob('trash', op.made, mode)
    case 'restore':
      return replayJob('trash', op.paths, mode)
    case 'create': {
      // only while still empty: what the user put in it since is theirs (and a drive without a bin deletes for good)
      const e = await api.stat(op.path)
      if (e.isDir ? (await api.listDir(op.path)).length : e.size) throw new Error(t('undoChanged'))
      return replayJob('trash', [op.path], mode)
    }
    case 'trash': {
      // the bin entry deleted at the recorded time (to the second), so an older one with the same path stays put
      const bin = await api.binList()
      const ids: string[] = []
      const byId = new Map<string, string>()
      for (const [p, at] of op.items) {
        const same = bin.filter((it) => samePath(join(it.originalParent, it.name), p))
        const hit = at
          ? same.filter((it) => Math.abs(it.deletedMs - at) <= 3000).sort((a, b) => Math.abs(a.deletedMs - at) - Math.abs(b.deletedMs - at))[0]
          : same.sort((a, b) => b.deletedMs - a.deletedMs)[0]
        if (hit) {
          ids.push(hit.id)
          byId.set(hit.id, p)
        }
      }
      if (!ids.length) throw new Error(t('undoGone'))
      const failed = await api.binRestore(ids)
      const bad = new Set(failed.map(([id]) => id))
      const restored = ids.filter((id) => !bad.has(id)).map((id) => byId.get(id)!)
      if (restored.length) recordOp({ kind: 'restore', paths: restored }, mode)
      refreshPath(TRASH)
      for (const p of byId.values()) refreshPath(parent(p) ?? p)
      if (failed.length) throw new Error(failed.slice(0, 3).map(([, m]) => m).join('\n'))
      return
    }
  }
}

async function step(mode: 'undo' | 'redo') {
  if (stepping || replays.length) return // the last step's job hasn't finished: held Ctrl+Z must not stack them
  const op = (mode === 'undo' ? undoStack : redoStack).pop()
  if (!op) return toast(t(mode === 'undo' ? 'nothingToUndo' : 'nothingToRedo'))
  stepping = true
  try {
    await revert(op, mode)
    toast(t(mode === 'undo' ? 'undone' : 'redone'))
  } catch (e) {
    toast(errText(e), 'error')
  } finally {
    stepping = false
  }
}
export const undo = () => step('undo')
export const redo = () => step('redo')

export function toggleBookmark(path: string) {
  if (path === DRIVES) return
  const i = bookmarks.findIndex((b) => samePath(b.path, path))
  if (i >= 0) bookmarks.splice(i, 1)
  else bookmarks.push({ name: basename(path) || path, path })
}

export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    toast(t('pathCopied'))
  } catch (e) {
    toast(errText(e), 'error')
  }
}

// ------------------------------------------------------------------ views

export const viewOf = (tab: Tab): ViewMode => tab.viewMode ?? settings.view
export const groupOf = (tab: Tab): GroupBy => tab.groupOverride ?? settings.groupBy

/** The i18n key naming the tab's view; grid is split into M / L / XL icons by zoom. */
export function viewLabel(tab: Tab): Key {
  const v = viewOf(tab)
  if (v !== 'grid') return v === 'details' ? 'viewDetails' : v === 'tree' ? 'viewTree' : 'viewList'
  const z = zoomOf(tab)
  return z < 1 ? 'viewMedium' : z < 1.75 ? 'viewLarge' : 'viewXL'
}

/** The remembered view for `path`: its own, or the nearest ancestor's saved "with subfolders". */
function findView(path: string): [string, FolderView] | null {
  let p: string | null = path
  for (let own = true; p && p !== DRIVES; own = false, p = parent(p)) {
    const r = folderViews[p.toLowerCase()]
    if (r && (own || r.sub)) return [p.toLowerCase(), r]
  }
  return null
}

function applyFolderView(tab: Tab, path: string) {
  const hit = findView(path)
  if (hit) {
    const [k, r] = hit
    tab.remembered = k
    tab.sortKey = r.sortKey
    tab.sortDir = r.sortDir
    tab.viewMode = r.view
    tab.groupOverride = r.groupBy
  } else {
    // a folder without a remembered view: the defaults, dropping unsaved changes made in the last folder
    tab.remembered = null
    tab.viewMode = null
    tab.groupOverride = null
    tab.sortKey = settings.sortKey
    tab.sortDir = settings.sortDir
  }
  tab.zoom = null
}

/** Whether the tab's folder has its own remembered view, follows an ancestor's, or has none. */
export function folderScope(tab: Tab): 'none' | 'this' | 'sub' | 'inherited' {
  const r = folderViews[tab.path.toLowerCase()]
  if (r) return r.sub ? 'sub' : 'this'
  return tab.remembered && folderViews[tab.remembered] ? 'inherited' : 'none'
}

/** The ancestor folder (original case) whose "with subfolders" view applies to `path` when it has none of its own. */
export function inheritedFrom(path: string): string | null {
  for (let p = parent(path); p && p !== DRIVES; p = parent(p)) if (folderViews[p.toLowerCase()]?.sub) return p
  return null
}

/** The tab's sort as saved into a folder view or the default: "location" only exists in search results. */
const savedSort = (tab: Tab): SortKey => (tab.sortKey === 'location' ? 'name' : tab.sortKey)

/** Give the tab's folder its own remembered view (`this` / `sub`), or drop it (`none`). */
export function setFolderScope(tab: Tab, scope: 'none' | 'this' | 'sub') {
  if (tab.path === DRIVES || tab.path === TRASH) return
  const k = tab.path.toLowerCase()
  if (scope === 'none') {
    delete folderViews[k]
    delete zooms[k] // the default zoom applies again too
  } else {
    const z = zoomOf(tab) // keep the zoom the folder was showing, e.g. an ancestor's or an unsaved one
    folderViews[k] = { sortKey: savedSort(tab), sortDir: tab.sortDir, view: viewOf(tab), groupBy: groupOf(tab), sub: scope === 'sub' }
    delete zooms[k]
    if (z !== 1) zooms[k] = z
  }
  // every open tab at or under this folder (this one too) follows the change
  for (const t of allTabs()) if (isInside(t.path, tab.path)) applyFolderView(t, t.path)
}

/** Put the tab back to the default view, sort and zoom (saved into its remembered view, if any). */
export function restoreView(tab: Tab) {
  if (tab.path === DRIVES || tab.path === TRASH) return
  setView(tab, settings.view)
  setGroup(tab, settings.groupBy)
  setSort(tab, settings.sortKey, settings.sortDir)
  setZoom(tab, settings.zoom)
  // no remembered view: follow the default again, even after it changes
  if (!tab.remembered) {
    tab.viewMode = null
    tab.groupOverride = null
    tab.zoom = null
  }
}

/** File Pilot's "modified, not saved": a folder without a remembered view whose view, grouping or sort differs from the default. */
export function viewChanged(tab: Tab) {
  if (tab.remembered || tab.path === DRIVES || tab.path === TRASH || tab.searchActive) return false
  return viewOf(tab) !== settings.view || groupOf(tab) !== settings.groupBy || savedSort(tab) !== settings.sortKey || tab.sortDir !== settings.sortDir || zoomOf(tab) !== settings.zoom
}

/** Make the tab's current view, grouping, sort and zoom the default for folders without their own. */
export function setDefaultView(tab: Tab) {
  if (tab.path === DRIVES || tab.path === TRASH) return
  Object.assign(settings, { view: viewOf(tab), groupBy: groupOf(tab), sortKey: savedSort(tab), sortDir: tab.sortDir, zoom: zoomOf(tab) })
  if (!tab.remembered) {
    tab.viewMode = null
    tab.groupOverride = null
    tab.zoom = null
  }
}

/** Write the tab's current sort / view / grouping into its remembered folder view, if it has one. */
export function rememberView(tab: Tab) {
  const r = tab.remembered ? folderViews[tab.remembered] : null
  if (r) Object.assign(r, { sortKey: savedSort(tab), sortDir: tab.sortDir, view: viewOf(tab), groupBy: groupOf(tab) })
}

/** Saved into the folder's remembered view; without one it stays with the tab, unsaved (like sort), until
 *  "This folder" or "Set as default" saves it or "Restore view" drops it. */
export function setView(tab: Tab, v: ViewMode) {
  if (tab.path === DRIVES) return // always Details there
  tab.viewMode = v
  rememberView(tab)
}

export function setGroup(tab: Tab, g: GroupBy) {
  tab.groupOverride = g
  tab.collapsed = new Set()
  rememberView(tab)
}

export function setSort(tab: Tab, key: SortKey, dir: 1 | -1) {
  tab.sortKey = key
  tab.sortDir = dir
  rememberView(tab)
}

/** FilePilot's "Cycle folder view": not saved -> this folder -> this folder and subfolders. */
export function cycleFolderView(tab: Tab) {
  if (tab.path === DRIVES || tab.path === TRASH) return
  const s = folderScope(tab) // 'inherited' counts as none
  const next = s === 'this' ? 'sub' : s === 'sub' ? 'none' : 'this'
  setFolderScope(tab, next)
  toast(t(next === 'this' ? 'folderViewThis' : next === 'sub' ? 'folderViewSub' : 'folderViewNone'))
}

/** Tree view: open or close a folder in place. Closing also closes everything inside it. */
export async function toggleTree(tab: Tab, e: Entry, open?: boolean) {
  if (!e.isDir) return
  const isOpen = tab.treeOpen.has(e.path)
  if (open ?? !isOpen) {
    if (isOpen) return
    const kids = await api.listDir(e.path).catch((err) => {
      toast(errText(err), 'error')
      return null
    })
    if (kids) tab.treeOpen = new Map(tab.treeOpen).set(e.path, kids)
  } else {
    const m = new Map(tab.treeOpen)
    for (const k of m.keys()) if (isInside(k, e.path)) m.delete(k)
    tab.treeOpen = m
  }
}

/** Open every folder in view one level, or close them all. */
export async function treeAll(tab: Tab, open: boolean) {
  if (!open) tab.treeOpen = new Map()
  else await Promise.all(tab.view.filter((e) => e.isDir && !tab.treeOpen.has(e.path)).map((d) => toggleTree(tab, d, true)))
}

// ------------------------------------------------------------------ recycle bin

async function binEntries(): Promise<Entry[]> {
  return (await api.binList()).map((b) => ({
    name: b.name,
    path: b.id,
    isDir: b.isDir,
    isLink: false,
    hidden: false,
    readonly: false,
    size: b.size,
    modified: b.deletedMs, // shown as "Date deleted"
    created: 0,
    ext: b.isDir ? '' : (b.name.includes('.') ? b.name.slice(b.name.lastIndexOf('.') + 1).toLowerCase() : ''),
    origin: b.originalParent,
  }))
}

/** Put the selected Recycle Bin items back where they came from (never over an existing file). */
export async function restoreItems(tab: Tab) {
  const sel = targetEntries(tab)
  if (tab.path !== TRASH || !sel.length) return
  try {
    const failed = await api.binRestore(sel.map((e) => e.path))
    if (failed.length) toast(failed.slice(0, 3).map(([, m]) => m).join('\n'), 'error')
    else toast(t('restored', { n: sel.length }))
  } catch (e) {
    toast(errText(e), 'error')
  }
  refreshPath(TRASH)
  for (const dir of new Set(sel.map((e) => e.origin ?? ''))) if (dir) refreshPath(dir)
}

/** Delete Recycle Bin items for good, after confirming. */
export async function purgeItems(tab: Tab, all = false) {
  const items = all ? tab.entries : targetEntries(tab)
  if (tab.path !== TRASH || !items.length) return
  const q = all ? t('confirmEmptyBin', { n: items.length }) : t('confirmDelete', { n: items.length })
  if (!(await confirmBox(q, true))) return
  try {
    await api.binPurge(items.map((e) => e.path))
  } catch (e) {
    toast(errText(e), 'error')
  }
  refreshPath(TRASH)
}

/** Paste the clipboard's items as shortcuts (.lnk) into this folder. */
export async function pasteShortcuts(tab: Tab) {
  if (!clipboard.paths.length || tab.path === DRIVES || tab.path === TRASH || tab.searchActive) return
  try {
    const made = await api.createShortcuts([...clipboard.paths], tab.path)
    await refresh(tab)
    if (made.length) {
      tab.selected = new Set(made)
      tab.focus = made[0]
      tab.scrollToFocus++
    }
  } catch (e) {
    toast(errText(e), 'error')
  }
}

// ------------------------------------------------------------------ zoom & text size

export const ZOOM_MIN = 0.6
export const ZOOM_MAX = 3
export const FONT_MIN = 11
export const FONT_MAX = 20
// A remembered view keeps its zoom (per folder; an inherited view's lives with the ancestor) and saves every change;
// elsewhere a zoom change is unsaved, held by the tab like its view (File Pilot), until saved or the tab moves on
/** Item size in the tab's listing: icons, rows, thumbnails. */
export function zoomOf(tab: Tab) {
  // a saved view with no zoom entry is 100% (views saved before the default zoom existed)
  return tab.remembered ? (zooms[tab.remembered] ?? 1) : (tab.zoom ?? settings.zoom)
}

export function setZoom(tab: Tab, z: number) {
  z = Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z)) * 100) / 100
  const k = tab.remembered
  if (!k) return void (tab.zoom = z)
  delete zooms[k] // re-insert last, so the oldest entries are trimmed first
  if (z !== 1) zooms[k] = z
  const keys = Object.keys(zooms)
  for (const old of keys.slice(0, Math.max(0, keys.length - 500))) delete zooms[old]
}

/** Whole-UI text size, like FilePilot's font size (Ctrl+Shift+= / Ctrl+- / Ctrl+0). */
export function stepFont(d: number) {
  settings.fontSize = d ? Math.min(FONT_MAX, Math.max(FONT_MIN, settings.fontSize + d)) : 13
}

// ------------------------------------------------------------------ grouping

const KIND_ORDER: Kind[] = ['folder', 'doc', 'pdf', 'sheet', 'slide', 'text', 'image', 'video', 'audio', 'archive', 'code', 'exe', 'font', 'file']
const DAY = 86_400_000
export type Group = { rank: number; label: string }

/** How entries are bucketed for "Group by"; null = no grouping. Lower rank comes first. */
export function groupFn(by: GroupBy): ((e: Entry) => Group) | null {
  if (by === 'type') {
    return (e) => {
      const k = kindOf(e)
      const r = KIND_ORDER.indexOf(k)
      return { rank: r < 0 ? KIND_ORDER.length : r, label: t(('kind_' + k) as Key) }
    }
  }
  if (by === 'name') {
    return (e) => {
      const c = [...e.name.normalize('NFC')][0]?.toUpperCase() ?? ''
      if (/\d/.test(c)) return { rank: 0, label: '0–9' }
      if (!/\p{L}/u.test(c)) return { rank: 1, label: '#' }
      return { rank: 2 + (c.codePointAt(0) ?? 0), label: c }
    }
  }
  if (by === 'size') {
    const steps: [number, Key][] = [[0, 'size_empty'], [16 << 10, 'size_tiny'], [1 << 20, 'size_small'], [128 << 20, 'size_medium'], [1 << 30, 'size_large']]
    return (e) => {
      if (e.isDir) return { rank: 0, label: t('kind_folder') }
      const i = steps.findIndex(([max]) => e.size <= max)
      return i < 0 ? { rank: steps.length + 1, label: t('size_huge') } : { rank: i + 1, label: t(steps[i][1]) }
    }
  }
  if (by === 'date' || by === 'created') {
    const now = new Date()
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
    const buckets: [number, Key][] = [
      [today, 'date_today'],
      [today - DAY, 'date_yesterday'],
      [today - 6 * DAY, 'date_week'],
      [today - 29 * DAY, 'date_month'],
      [new Date(now.getFullYear(), 0, 1).getTime(), 'date_year'],
    ]
    const field = by === 'date' ? 'modified' : 'created'
    return (e) => {
      const when = e[field]
      if (!when) return { rank: buckets.length + 1, label: t('date_none') }
      const i = buckets.findIndex(([from]) => when >= from)
      return i < 0 ? { rank: buckets.length, label: t('date_older') } : { rank: i, label: t(buckets[i][1]) }
    }
  }
  return null
}

// ------------------------------------------------------------------ flash jump

const HINT_KEYS = 'asdfghjklqwertyuiopzxcvbnm'

/** Label every item on screen (all panes) with one or two letters; typing a label jumps to it. */
export function startFlash() {
  const items: { pane: number; path: string }[] = []
  for (let i = 0; i < settings.paneCount; i++) {
    if (panes[i].tabs.length) for (const e of ui.visible[i]()) items.push({ pane: i, path: e.path })
  }
  const n = HINT_KEYS.length
  const hints = new Map<string, { pane: number; path: string }>()
  items.slice(0, n * n).forEach((it, i) => {
    hints.set(items.length <= n ? HINT_KEYS[i] : HINT_KEYS[Math.floor(i / n)] + HINT_KEYS[i % n], it)
  })
  app.flash = hints.size ? { hints, typed: '' } : null
}

/** Feed one typed letter to flash jump. `open` = also open the item (Shift). */
export function flashKey(ch: string, open: boolean) {
  const f = app.flash
  if (!f) return
  const typed = f.typed + ch
  const hit = f.hints.get(typed)
  if (hit) {
    app.flash = null
    const tab = panes[hit.pane].tab
    app.activePane = hit.pane
    selectOnly(tab, hit.path)
    tab.scrollToFocus++
    ui.focusList[hit.pane]()
    updateTitle()
    const e = tab.view.find((x) => x.path === hit.path)
    if (open && e) openEntry(tab, e)
  } else if ([...f.hints.keys()].some((h) => h.startsWith(typed))) f.typed = typed
  else app.flash = null
}

// ------------------------------------------------------------------ selection by pattern & archives

let lastPattern = '*.'
export async function selectByPattern(tab: Tab) {
  const q = await prompt(t('selectPatternPrompt'), lastPattern, false)
  const m = q ? makeMatcher(q) : null
  if (!m) return
  lastPattern = q!
  const s = new Set(tab.selected)
  const hits = tab.view.filter((e) => m(e.name))
  for (const e of hits) s.add(e.path)
  tab.selected = s
  if (hits.length) {
    tab.focus = hits[0].path
    tab.scrollToFocus++
  }
}

/** Run an archive job per source folder, so results land next to their sources. */
function archiveJob(kind: 'compress' | 'extract', paths: string[]) {
  const byDir = new Map<string, string[]>()
  for (const p of paths) {
    const d = parent(p)
    if (d && d !== DRIVES) byDir.set(d, [...(byDir.get(d) ?? []), p])
  }
  for (const [dir, ps] of byDir) api.startJob(kind, ps, dir).catch((e) => toast(errText(e), 'error'))
}

export function compressItems(tab: Tab) {
  if (tab.path !== DRIVES && tab.path !== TRASH) archiveJob('compress', targets(tab))
}

export function extractItems(tab: Tab) {
  if (tab.path === TRASH) return
  archiveJob('extract', targetEntries(tab).filter((e) => e.ext === 'zip').map((e) => e.path))
}

// ------------------------------------------------------------------ startup & events

const refreshTimers = new Map<string, number>()
let pendingSizes: DirSize[] = []

// Settings that follow the main window live in extra windows (layout and pane settings stay per window)
const SYNCED = [
  'lang', 'theme', 'accent', 'fontSize', 'showHidden', 'keys', 'nativeIcons', 'showExt', 'altRows', 'rowSpacing',
  'dirOrder', 'vimKeys', 'pinned', 'checkboxes', 'dimInactive', 'showFiles', 'showFolders', 'askTrash', 'shellItems',
] as const

function syncFromOtherWindows(e: StorageEvent) {
  if (!e.newValue) return
  try {
    const v = JSON.parse(e.newValue)
    if (e.key === 'folio.bookmarks' && Array.isArray(v) && JSON.stringify(v) !== JSON.stringify(bookmarks)) bookmarks.splice(0, bookmarks.length, ...v)
    if (e.key === 'folio.settings' && SECONDARY) for (const k of SYNCED) if (k in v) (settings as Record<string, unknown>)[k] = v[k]
  } catch {}
}

/** Open another Folio window at `path` (Ctrl+N). */
export async function openWindow(path: string) {
  const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow')
  const w = new WebviewWindow(`folio-${Date.now()}`, { url: '/?path=' + encodeURIComponent(path), title: 'Folio', width: 1100, height: 720, decorations: false })
  w.once('tauri://error', (e) => toast(String(e.payload), 'error'))
}

let started = false

export async function init() {
  // Dev hot reload re-mounts App; restoring the session twice would duplicate every tab
  if (started) return
  started = true
  i18n.lang = settings.lang
  sys.places = await api.getPlaces().catch(() => [])
  loadDrives()
  window.addEventListener('storage', syncFromOtherWindows)

  const home = sys.places.find((p) => p.key === 'home')?.path ?? DRIVES
  if (SECONDARY) {
    settings.paneCount = 1
    settings.split = { pane: 0 }
    const start = new URLSearchParams(location.search).get('path') || home
    const tab = new Tab()
    panes[0].tabs.push(tab)
    navigate(tab, start)
    app.activePane = 0
    listenEvents()
    return
  }
  type Saved = { activePane: number; panes: { active: number; tabs: string[] }[] }
  let saved: Saved | null = null
  try {
    saved = JSON.parse(localStorage.getItem('folio.session') ?? 'null')
  } catch {}
  panes.forEach((pane, i) => {
    const s = saved?.panes?.[i]
    if (!s?.tabs?.length && i >= settings.paneCount) return // created when the layout grows
    const paths = s?.tabs?.length ? s.tabs : [home]
    for (const p of paths) {
      const tab = new Tab()
      pane.tabs.push(tab)
      navigate(tab, p).then(() => {
        if (tab.path === DRIVES && p !== DRIVES) navigate(tab, home)
      })
    }
    pane.active = Math.min(s?.active ?? 0, pane.tabs.length - 1)
  })
  const ap = saved?.activePane ?? 0
  app.activePane = ap < settings.paneCount && panes[ap].tabs.length ? ap : 0

  listenEvents()
}

function listenEvents() {
  listen<{ key: string; path: string }>('dir-changed', (e) => {
    const tab = allTabs().find((t) => t.id === e.payload.key)
    if (!tab || !samePath(tab.path, e.payload.path)) return
    clearTimeout(refreshTimers.get(tab.id))
    refreshTimers.set(tab.id, window.setTimeout(() => refresh(tab), 200))
  })
  listen<{ id: number; entries: Entry[] }>('search-batch', (e) => {
    const tab = allTabs().find((t) => t.searchActive && t.searchId === e.payload.id)
    if (tab) tab.searchResults = tab.searchResults.concat(e.payload.entries)
  })
  listen<{ id: number; truncated: boolean }>('search-done', (e) => {
    const tab = allTabs().find((t) => t.searchId === e.payload.id)
    if (tab) {
      tab.searchRunning = false
      tab.searchTruncated = e.payload.truncated
    }
  })
  listen<JobProgress>('job-progress', (e) => {
    jobs[e.payload.id] = e.payload
  })
  listen<JobDone>('job-done', (e) => {
    const d = e.payload
    delete jobs[d.id]
    jobUndo(d)
    // a move stops every size scan (they would block its rename): the shown tabs start theirs again
    if (d.kind === 'move') for (const tab of allTabs()) tab.sizedFor = ''
    if (d.kind === 'trash') refreshPath(TRASH)
    if (d.cancelled) toast(t('cancelled'))
    else if (d.errors.length) {
      toast(t('jobErrors', { n: d.errors.length }) + '\n' + d.errors.slice(0, 3).join('\n'), 'error')
    }
    // Watchers usually catch this, but network drives may not report changes
    const dirs = new Set<string>()
    if (d.dest) dirs.add(d.dest)
    for (const s of d.sources) {
      const p = parent(s)
      if (p) dirs.add(p)
    }
    for (const dir of dirs) refreshPath(dir)
  })
  listen<DirSize>('dir-size', (e) => {
    if (!pendingSizes.length) requestAnimationFrame(flushSizes)
    pendingSizes.push(e.payload)
  })
}

function flushSizes() {
  const batch = pendingSizes
  pendingSizes = []
  for (const tab of allTabs()) {
    let m: Map<string, Omit<DirSize, 'path'>> | null = null
    for (const { path, ...s } of batch) {
      if (samePath(parent(path) ?? '', tab.path)) {
        m ??= new Map(tab.dirSizes)
        m.set(path, s)
      }
    }
    if (m) tab.dirSizes = m
  }
}

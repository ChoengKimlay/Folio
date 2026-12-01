import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { api, type ConflictPolicy, type Drive, type Entry, type JobDone, type JobProgress, type Place, type DirSize } from './api'
import { DRIVES, basename, driveOf, isInside, join, parent, samePath } from './paths'
import { collator, kindOf, makeMatcher, type Kind } from './format'
import { i18n, t, type Key, type Lang } from './i18n.svelte'
import type { GlyphName } from './components/Glyph.svelte'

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
export type ViewMode = 'details' | 'grid'
export type GroupBy = 'none' | 'type' | 'date'
export type Theme = 'dark' | 'light' | 'system' | 'midnight' | 'slate' | 'sepia'
export const THEMES: Theme[] = ['dark', 'light', 'system', 'midnight', 'slate', 'sepia']
const LIGHT_THEMES = new Set<Theme>(['light', 'sepia'])
export const MAX_PANES = 4

const defaultSettings = {
  lang: 'en' as Lang,
  theme: 'dark' as Theme,
  accent: '', // '' = the theme's own accent
  showHidden: false,
  paneCount: 1,
  groupBy: 'none' as GroupBy,
  tree: true,
  nativeIcons: true,
  /** Shortcut overrides by command id; a command missing here uses its default keys. */
  keys: {} as Record<string, string[]>,
  preview: false,
  sidebar: true,
  view: 'details' as ViewMode,
  askTrash: false,
  autoSizes: false,
  fontSize: 13,
  foldersFirst: true,
  sidebarWidth: 220,
  previewWidth: 340,
  cols: { modified: 150, type: 120, size: 90, location: 260 },
}
export type Settings = typeof defaultSettings

function loadSettings(): Settings {
  const s = load('folio.settings', defaultSettings) as Settings & { dual?: boolean }
  if (s.dual && s.paneCount < 2) s.paneCount = 2 // settings saved before multi-pane layouts
  delete s.dual
  if (!THEMES.includes(s.theme)) s.theme = 'dark'
  s.paneCount = Math.max(1, Math.min(MAX_PANES, s.paneCount))
  return s
}

export const settings: Settings = $state(loadSettings())
export const bookmarks: { name: string; path: string }[] = $state(loadArr('folio.bookmarks'))
export const recent: string[] = $state(loadArr('folio.recent'))

$effect.root(() => {
  $effect(() => {
    localStorage.setItem('folio.settings', JSON.stringify(settings))
    i18n.lang = settings.lang
    document.documentElement.lang = settings.lang
  })
  $effect(() => localStorage.setItem('folio.bookmarks', JSON.stringify(bookmarks)))
  $effect(() => localStorage.setItem('folio.recent', JSON.stringify(recent)))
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
  sortKey: SortKey = $state('name')
  sortDir: 1 | -1 = $state(1)
  filter = $state('')
  searchActive = $state(false)
  searchQuery = $state('')
  searchRunning = $state(false)
  searchTruncated = $state(false)
  searchResults: Entry[] = $state.raw([])
  searchId = 0
  dirSizes: Map<string, number> = $state.raw(new Map())
  space: { free: number; total: number } | null = $state(null)
  renaming: string | null = $state(null)
  scrollTop = 0
  scrollToFocus = $state(0)
  navSeq = 0

  title = $derived(this.path === DRIVES ? t('thisPC') : basename(this.path))

  view: Entry[] = $derived.by(() => {
    const src = this.searchActive ? this.searchResults : this.entries
    const m = makeMatcher(this.searchActive ? '' : this.filter)
    const show = settings.showHidden
    const list = src.filter((e) => (show || !e.hidden) && (!m || m(e.name)))
    const k = this.sortKey
    const d = this.sortDir
    const sizes = this.dirSizes
    const ff = settings.foldersFirst
    const sz = (e: Entry) => (e.isDir ? (sizes.get(e.path) ?? -1) : e.size)
    const group = this.path === DRIVES ? null : groupFn(settings.groupBy)
    list.sort((a, b) => {
      if (group) {
        const g = group(a).rank - group(b).rank
        if (g) return g
      }
      if (ff && a.isDir !== b.isDir) return a.isDir ? -1 : 1
      let r = 0
      switch (k) {
        case 'size': r = sz(a) - sz(b); break
        case 'modified': r = a.modified - b.modified; break
        case 'created': r = a.created - b.created; break
        case 'type': r = collator.compare(a.ext, b.ext); break
        case 'location': r = collator.compare(a.path, b.path); break
      }
      if (r === 0) r = collator.compare(a.name, b.name)
      return r * d
    })
    return list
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
  menu: null as null | { x: number; y: number; items: MenuItem[] },
  dialog: null as null | DialogState,
  drag: null as null | { paths: string[]; x: number; y: number; target: string | null; copy: boolean },
  /** Flash jump: hint label -> item, and the letters typed so far */
  flash: null as null | { hints: Map<string, { pane: number; path: string }>; typed: string },
})

export type MenuItem =
  | { label: string; hint?: string; icon?: GlyphName; run?: () => void; danger?: boolean; checked?: boolean; items?: MenuItem[] }
  | 'sep'

export const sys = $state({ drives: [] as Drive[], places: [] as Place[] })
export const clipboard = $state({ mode: 'copy' as 'copy' | 'cut', paths: [] as string[] })
export const jobs: Record<number, JobProgress> = $state({})
export const toasts: { id: number; text: string; kind: 'info' | 'error' }[] = $state([])
const closedTabs: string[] = []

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
  return { name: d.label, path: d.path, isDir: true, isLink: false, hidden: false, readonly: false, size: d.total, modified: 0, created: 0, ext: '' }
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
    const sel = opts.select ?? null
    tab.selected = sel ? new Set([sel]) : new Set()
    tab.focus = sel ?? tab.view[0]?.path ?? null
    tab.anchor = sel
    tab.scrollTop = 0
    tab.scrollToFocus++
    tab.space = null
    if (path !== DRIVES) {
      addRecent(path)
      api.watch(tab.id, path).catch(() => {})
      api.diskSpace(path).then((s) => (tab.space = s)).catch(() => {})
      if (settings.autoSizes) calcSizes(tab)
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
    const entries = tab.path === DRIVES ? (await loadDrives(), sys.drives.map(driveEntry)) : await api.listDir(tab.path)
    if (seq !== tab.navSeq) return
    tab.entries = entries
    const exists = new Set(entries.map((e) => e.path))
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
  if (app.activePane >= n) app.activePane = 0
  saveSession()
  updateTitle()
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
  if (recent.length > 40) recent.length = 40
}

function saveSession() {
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

export async function startSearch(tab: Tab, query: string) {
  if (!query.trim() || tab.path === DRIVES) return
  tab.searchActive = true
  tab.searchQuery = query
  tab.searchResults = []
  tab.searchRunning = true
  tab.searchTruncated = false
  tab.selected = new Set()
  tab.focus = null
  tab.searchId = await api.searchStart(tab.path, query, settings.showHidden)
}

export function stopSearch(tab: Tab) {
  if (tab.searchRunning) api.searchCancel().catch(() => {})
  tab.searchActive = false
  tab.searchRunning = false
  tab.searchResults = []
  tab.searchQuery = ''
  tab.selected = new Set()
  tab.focus = tab.view[0]?.path ?? null
}

export function calcSizes(tab: Tab) {
  const dirs = tab.entries.filter((e) => e.isDir && !e.isLink).map((e) => e.path)
  if (dirs.length && tab.path !== DRIVES) api.dirSizesStart(dirs).catch(() => {})
}

// ------------------------------------------------------------------ file operations

export function copyToClipboard(tab: Tab, mode: 'copy' | 'cut') {
  const paths = targets(tab)
  if (!paths.length) return
  clipboard.mode = mode
  clipboard.paths = paths
  toast(t(mode === 'copy' ? 'copied' : 'cutDone', { n: paths.length }))
}

export async function paste(tab: Tab) {
  if (!clipboard.paths.length || tab.path === DRIVES || tab.searchActive) return
  const paths = [...clipboard.paths]
  const mode = clipboard.mode
  const ok = await transfer(mode === 'cut' ? 'move' : 'copy', paths, tab.path)
  if (ok && mode === 'cut') clipboard.paths = []
}

export async function transfer(kind: 'copy' | 'move', paths: string[], dest: string) {
  if (!paths.length || dest === DRIVES) return false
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
  const move = forceMove || (!forceCopy && paths.every((p) => driveOf(p) === driveOf(dest)))
  transfer(move ? 'move' : 'copy', paths, dest)
}

export async function deleteItems(tab: Tab, permanent: boolean) {
  const paths = targets(tab)
  if (!paths.length || tab.path === DRIVES) return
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
  if (tab.path === DRIVES || tab.searchActive) return
  try {
    const p = await api.createFolder(tab.path, t('defaultFolder'))
    await refresh(tab)
    selectOnly(tab, p)
    tab.scrollToFocus++
    tab.renaming = p
  } catch (e) {
    toast(errText(e), 'error')
  }
}

export async function newFile(tab: Tab) {
  if (tab.path === DRIVES || tab.searchActive) return
  try {
    const p = await api.createFile(tab.path, t('defaultFile'))
    await refresh(tab)
    selectOnly(tab, p)
    tab.scrollToFocus++
    tab.renaming = p
  } catch (e) {
    toast(errText(e), 'error')
  }
}

export function startRename(tab: Tab) {
  if (tab.path === DRIVES) return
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
    await refresh(tab)
    if (tab.searchActive) {
      tab.searchResults = tab.searchResults.map((e) => (e.path === path ? { ...e, name, path: np } : e))
    }
    selectOnly(tab, np)
  } catch (e) {
    toast(errText(e), 'error')
  }
}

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

// ------------------------------------------------------------------ grouping

const KIND_ORDER: Kind[] = ['folder', 'doc', 'pdf', 'sheet', 'slide', 'text', 'image', 'video', 'audio', 'archive', 'code', 'exe', 'font', 'file']
const DAY = 86_400_000
export type Group = { rank: number; label: Key }

/** How entries are bucketed for "Group by"; null = no grouping. Lower rank comes first. */
export function groupFn(by: GroupBy): ((e: Entry) => Group) | null {
  if (by === 'type') {
    return (e) => {
      const k = kindOf(e)
      const r = KIND_ORDER.indexOf(k)
      return { rank: r < 0 ? KIND_ORDER.length : r, label: ('kind_' + k) as Key }
    }
  }
  if (by === 'date') {
    const now = new Date()
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
    const buckets: [number, Key][] = [
      [today, 'date_today'],
      [today - DAY, 'date_yesterday'],
      [today - 6 * DAY, 'date_week'],
      [today - 29 * DAY, 'date_month'],
      [new Date(now.getFullYear(), 0, 1).getTime(), 'date_year'],
    ]
    return (e) => {
      if (!e.modified) return { rank: buckets.length + 1, label: 'date_none' }
      const i = buckets.findIndex(([from]) => e.modified >= from)
      return i < 0 ? { rank: buckets.length, label: 'date_older' } : { rank: i, label: buckets[i][1] }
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
  if (tab.path !== DRIVES) archiveJob('compress', targets(tab))
}

export function extractItems(tab: Tab) {
  archiveJob('extract', targetEntries(tab).filter((e) => e.ext === 'zip').map((e) => e.path))
}

// ------------------------------------------------------------------ startup & events

const refreshTimers = new Map<string, number>()
let pendingSizes: DirSize[] = []

export async function init() {
  i18n.lang = settings.lang
  sys.places = await api.getPlaces().catch(() => [])
  loadDrives()

  const home = sys.places.find((p) => p.key === 'home')?.path ?? DRIVES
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
    let m: Map<string, number> | null = null
    for (const s of batch) {
      if (samePath(parent(s.path) ?? '', tab.path)) {
        m ??= new Map(tab.dirSizes)
        m.set(s.path, s.size)
      }
    }
    if (m) tab.dirSizes = m
  }
}

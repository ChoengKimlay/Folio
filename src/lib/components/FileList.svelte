<script lang="ts">
  import { onMount, tick, untrack } from 'svelte'
  import { api, fileSrc, type Entry, type ShellItem } from '../api'
  import { formatCount, formatDate, formatSize, IMAGE_PREVIEW, kindOf, splitName } from '../format'
  import { t } from '../i18n.svelte'
  import { DRIVES, parent } from '../paths'
  import {
    app, clipboard, commitRename, copyText, copyToClipboard, deleteItems, newFile, newFolder,
    openEntry, paste, refresh, selectOnly, selectRange, settings, showProps, startRename, sys,
    targetEntries, targets, toggleBookmark, transfer, otherPane, calcSizes, ui, bookmarks,
    type MenuItem, type SortKey, type Tab, toast, groupFn, compressItems, extractItems, selectAll,
    selectByPattern, invertSelection, setPaneCount, splitPane, closePane, evenPanes, openWindow, restoreItems, purgeItems, pasteShortcuts, type GroupBy, zoomOf, setZoom, viewOf, groupOf, setView,
    setGroup, setSort, rememberView, toggleTree, cycleFolderView, folderScope, updateTitle, type ViewMode,
  } from '../store.svelte'
  import { collapseGroups, duplicate, GROUP_LABEL, gridInfo, nativeMenu, shortcutFor, typesPopup, withKey, zoomBy } from '../commands'
  import { isWin, samePath, TRASH } from '../paths'
  import FileIcon from './FileIcon.svelte'
  import { thumb, UNSAFE } from '../thumbs.svelte'
  import Glyph from './Glyph.svelte'

  let { tab, paneIdx }: { tab: Tab; paneIdx: number } = $props()

  let box: HTMLDivElement
  let scrollTop = $state(0)
  let height = $state(400)
  let width = $state(600)

  const isActive = $derived(app.activePane === paneIdx)
  const isDrives = $derived(tab.path === DRIVES)
  const isTrash = $derived(tab.path === TRASH)
  const mode: ViewMode = $derived(isDrives ? 'details' : viewOf(tab))
  // "grid" = tile layout: thumbnails, or (listMode) compact name columns
  const grid = $derived(mode === 'grid' || mode === 'list')
  const listMode = $derived(mode === 'list')
  const tree = $derived(mode === 'tree' && !tab.searchActive)
  const baseSegs = $derived(tab.path.split(/[\\/]/).filter(Boolean).length)
  const depthOf = (e: Entry) => Math.max(0, e.path.split(/[\\/]/).filter(Boolean).length - baseSegs - 1)
  // Content zoom (per folder). Detail rows never go below the base height (stacked Khmer
  // glyphs would clip), so zooming out only shrinks thumbnails.
  const zoom = $derived(zoomOf(tab))
  // Row spacing only ever adds height: stacked Khmer glyphs need the default as a minimum
  const baseRow = $derived(Math.round(settings.fontSize * (2.45 + settings.rowSpacing * 0.3)))
  const rowH = $derived(Math.round(baseRow * Math.max(1, zoom)))
  const tileW = $derived(Math.round(settings.fontSize * (listMode ? 17 : 9.2) * zoom))
  // 3.5 = two name lines + padding; +1.5 = the size line under the name
  const tileH = $derived(listMode ? rowH : Math.round(settings.fontSize * (3.5 + 1.5 + 6.9 * zoom)))
  const cols = $derived(grid ? Math.max(1, Math.floor((width - 12) / tileW)) : 1)
  const itemH = $derived(grid ? tileH : rowH)
  // Details view with "Group by": a header row before each group
  type Header = { group: string; n: number; closed: boolean }
  type Row = Entry | Header
  const isHeader = (r: Row): r is Header => 'group' in r
  const group = $derived(!grid && !isDrives && !tree ? groupFn(groupOf(tab)) : null)
  const rows: Row[] = $derived.by(() => {
    if (!group) return tab.view
    const out: Row[] = []
    let h = null as Header | null
    for (const e of tab.sorted) {
      const g = group(e).label
      if (h?.group !== g) out.push((h = { group: g, n: 0, closed: tab.collapsed.has(g) }))
      h.n++
      if (!h.closed) out.push(e)
    }
    return out
  })

  function toggleGroup(g: string) {
    const s = new Set(tab.collapsed)
    if (!s.delete(g)) s.add(g)
    tab.collapsed = s
  }

  /** Name as shown: without the extension when "show extensions" is off. */
  const shown = (e: Entry) => (settings.showExt || e.isDir || !e.ext ? e.name : e.name.slice(0, -(e.ext.length + 1)))

  function toggleOne(e: Entry) {
    const s = new Set(tab.selected)
    if (!s.delete(e.path)) s.add(e.path)
    tab.selected = s
    tab.focus = e.path
    tab.anchor = e.path
  }
  const rowCount = $derived(grid ? Math.ceil(tab.view.length / cols) : rows.length)
  const headerH = $derived(grid ? 0 : baseRow)
  const start = $derived(Math.max(0, Math.floor(scrollTop / itemH) - 4))
  const end = $derived(Math.min(rowCount, Math.ceil((scrollTop + height) / itemH) + 4))
  const visible: Row[] = $derived(grid ? tab.view.slice(start * cols, end * cols) : rows.slice(start, end))
  const cutSet = $derived(clipboard.mode === 'cut' ? new Set(clipboard.paths) : new Set<string>())
  const showLocation = $derived((tab.searchActive || isTrash) && width > 640)
  const showType = $derived(width > 760)
  const showDate = $derived(width > 520 && !isDrives) // drives have no date
  // Folder sizes (always calculated): never on This PC, in the Recycle Bin or for search results
  const sizesShown = $derived(!isDrives && !isTrash && !tab.searchActive)
  const showCounts = $derived(width > 900 && sizesShown)
  // leading checkbox column; the header's box selects all / none of the shown items
  const pick = $derived(settings.checkboxes && !isDrives)
  const picked = $derived(pick && !grid ? tab.view.reduce((n, e) => n + +tab.selected.has(e.path), 0) : 0)
  const tpl = $derived(
    [pick && 'auto', 'minmax(140px, 1fr)', showLocation && 'var(--c-loc)', showDate && 'var(--c-mod)', showType && 'var(--c-type)', showCounts && 'var(--c-dirs) var(--c-files)', isDrives ? 'minmax(var(--c-size), 300px)' : 'var(--c-size)']
      .filter(Boolean)
      .join(' '),
  )
  const driveMap = $derived(new Map(sys.drives.map((d) => [d.path, d])))

  $effect(() => {
    gridInfo.cols[paneIdx] = cols
    gridInfo.pageRows[paneIdx] = Math.floor((height - headerH) / itemH)
  })

  // Restore scroll position when switching tabs
  let lastTab: Tab | null = null
  $effect(() => {
    const t = tab
    if (t !== lastTab && box) {
      lastTab = t
      box.scrollTop = t.scrollTop
      scrollTop = t.scrollTop
    }
  })

  // Folder sizes only for the tab on screen (not every restored tab): a new folder, or after a move stopped the scans
  $effect(() => {
    if (tab.sizedFor !== tab.path && !tab.loading) untrack(() => calcSizes(tab, tab.dirSizes.size > 0))
  })

  // Filtering, deleting, new search results: keep the cursor on a visible item, where it was (not back at the top)
  let focusIdx = 0
  $effect(() => {
    const v = tab.view
    const f = tab.focus
    const i = f == null ? -1 : v.findIndex((e) => e.path === f)
    if (i >= 0) focusIdx = i
    else if (v.length) tab.focus = v[Math.min(focusIdx, v.length - 1)].path
  })

  // Keep the focused item in view
  $effect(() => {
    tab.scrollToFocus
    const f = tab.focus
    if (!box || f == null) return
    const i = grid ? tab.view.findIndex((e) => e.path === f) : rows.findIndex((r) => !isHeader(r) && r.path === f)
    if (i < 0) return
    // show the group header too when the focus is the group's first item
    const row = grid ? Math.floor(i / cols) : i > 0 && isHeader(rows[i - 1]) ? i - 1 : i
    const top = row * itemH
    const viewH = box.clientHeight - headerH
    const to = top < box.scrollTop ? top : top + itemH > box.scrollTop + viewH ? top + itemH - viewH : null
    if (to === null) return
    // glide a short way (File Pilot's animations); jump far ones, and when Windows asks for less motion
    const near = Math.abs(to - box.scrollTop) < viewH * 2 && !matchMedia('(prefers-reduced-motion: reduce)').matches
    box.scrollTo({ top: to, behavior: near ? 'smooth' : 'instant' })
  })

  onMount(() => {
    ui.focusList[paneIdx] = () => box?.focus()
    ui.fitColumns[paneIdx] = fitColumns
    ui.visible[paneIdx] = () => {
      // rows fully or partly below the sticky header
      const top = box.scrollTop
      const bottom = top + box.clientHeight - headerH
      const first = Math.max(0, Math.floor(top / itemH))
      const last = Math.min(rowCount - 1, Math.ceil(bottom / itemH) - 1)
      if (grid) return tab.view.slice(first * cols, (last + 1) * cols)
      return rows.slice(first, last + 1).filter((r): r is Entry => !isHeader(r))
    }
    ui.rendered[paneIdx] = () => visible.filter((r): r is Entry => !isHeader(r))
    const ro = new ResizeObserver(() => {
      height = box.clientHeight
      width = box.clientWidth
    })
    ro.observe(box)
    // Ctrl+wheel zooms the listing; needs a non-passive listener to stop the page scrolling
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return
      e.preventDefault()
      setZoom(tab, zoomOf(tab) + (e.deltaY < 0 ? 0.1 : -0.1))
      tab.scrollToFocus++
      // File Pilot style: the view popup peeks over this pane, showing the zoom
      if (!app.viewPopup && !isDrives) {
        app.activePane = paneIdx
        app.viewPopup = 'peek'
      }
      app.zoomTick++
    }
    box.addEventListener('wheel', wheel, { passive: false })
    return () => {
      ro.disconnect()
      box.removeEventListener('wheel', wheel)
    }
  })

  function onScroll() {
    scrollTop = box.scrollTop
    tab.scrollTop = box.scrollTop
  }

  // ---------------------------------------------------------------- mouse

  let press: { path: string; x: number; y: number; defer: boolean } | null = null

  function down(e: PointerEvent, entry: Entry) {
    app.activePane = paneIdx
    if (e.button !== 0 || tab.renaming === entry.path) return
    const p = entry.path
    let defer = false
    if (e.shiftKey) selectRange(tab, p, e.ctrlKey)
    else if (e.ctrlKey) {
      const s = new Set(tab.selected)
      s.has(p) ? s.delete(p) : s.add(p)
      tab.selected = s
      tab.focus = p
      tab.anchor = p
    } else if (!tab.selected.has(p)) selectOnly(tab, p)
    else defer = true
    press = { path: p, x: e.clientX, y: e.clientY, defer }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up, { once: true })
  }

  function move(e: PointerEvent) {
    if (!press) return
    if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > 6) {
      const paths = tab.selected.has(press.path) ? targets(tab) : [press.path]
      if (!isDrives && !isTrash) app.drag = { paths, x: e.clientX, y: e.clientY, target: null, copy: e.ctrlKey }
      press = null
      window.removeEventListener('pointermove', move)
    }
  }

  /** File Pilot's "act on press": a double-click opens on its second press, not after the release */
  function pressOpen(e: MouseEvent, entry: Entry) {
    if (e.button !== 0 || e.detail !== 2 || e.ctrlKey || e.shiftKey || e.altKey || tab.renaming === entry.path) return
    // drop the pending press: its release would select the old path in the folder just opened
    press = null
    window.removeEventListener('pointermove', move)
    openEntry(tab, entry)
  }

  function up() {
    if (press?.defer) selectOnly(tab, press.path)
    press = null
    window.removeEventListener('pointermove', move)
  }

  function bgDown(e: PointerEvent) {
    app.activePane = paneIdx
    if (e.target === e.currentTarget || (e.target as HTMLElement).classList.contains('spacer')) {
      if (e.button === 0 && !e.ctrlKey && !e.shiftKey) tab.selected = new Set()
      // not on the scrollbar, which belongs to the list element too
      if (e.button === 0 && e.clientX < box.getBoundingClientRect().left + box.clientWidth && !isDrives) startMarquee(e)
    }
  }

  // ---------------------------------------------------------------- rectangle selection (drag on empty space)
  let spacerEl: HTMLDivElement | undefined = $state()
  /** in spacer coordinates; `fade`: released, fading out */
  let marquee: { x: number; y: number; w: number; h: number; fade: boolean } | null = $state(null)

  function startMarquee(e: PointerEvent) {
    const base = e.ctrlKey ? new Set(tab.selected) : new Set<string>()
    const at = (x: number, y: number) => {
      const r = spacerEl!.getBoundingClientRect()
      return [x - r.left, y - r.top]
    }
    const [x0, y0] = at(e.clientX, e.clientY)
    let last = { x: e.clientX, y: e.clientY }
    let live = false
    let raf = 0
    const update = () => {
      const [x1, y1] = at(last.x, last.y)
      const x = Math.min(x0, x1), y = Math.min(y0, y1), w = Math.abs(x1 - x0), h = Math.abs(y1 - y0)
      marquee = { x, y, w, h, fade: false }
      const s = new Set(base)
      // only the rows the box spans, not the whole folder
      const r0 = Math.max(0, Math.floor(y / itemH))
      const r1 = Math.min(rowCount - 1, Math.floor((y + h) / itemH))
      for (let r = r0; r <= r1; r++) {
        if (!grid) {
          const row = rows[r]
          if (row && !isHeader(row)) s.add(row.path)
          continue
        }
        for (let c = 0; c < cols; c++) {
          const left = c * tileW + 6
          const it = tab.view[r * cols + c]
          if (it && left < x + w && left + tileW - 6 > x && r * tileH + tileH - 6 > y) s.add(it.path)
        }
      }
      tab.selected = s
    }
    // keep scrolling while the pointer is held above or below the list
    const tick = () => {
      const b = box.getBoundingClientRect()
      const d = last.y < b.top + headerH ? last.y - b.top - headerH : last.y > b.bottom ? last.y - b.bottom : 0
      if (d) {
        box.scrollTop += Math.max(-40, Math.min(40, d / 2))
        update()
      }
      raf = requestAnimationFrame(tick)
    }
    const move = (ev: PointerEvent) => {
      last = { x: ev.clientX, y: ev.clientY }
      if (!live && Math.abs(ev.clientX - e.clientX) + Math.abs(ev.clientY - e.clientY) < 5) return
      if (!live) {
        live = true
        raf = requestAnimationFrame(tick)
      }
      update()
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      cancelAnimationFrame(raf)
      if (!marquee) return
      marquee.fade = true
      setTimeout(() => { if (marquee?.fade) marquee = null }, 160)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up, { once: true })
  }

  // ---------------------------------------------------------------- drag across checkboxes (File Pilot)
  /** while the button is held after pressing a checkbox: the state rows the pointer crosses get */
  let paint: boolean | null = null
  function paintRow(entry: Entry, on: boolean) {
    const s = new Set(tab.selected)
    if (on) s.add(entry.path)
    else s.delete(entry.path)
    tab.selected = s
    tab.focus = entry.path
    tab.anchor = entry.path
  }
  function paintStart(e: PointerEvent, entry: Entry) {
    e.stopPropagation()
    if (e.button !== 0) return
    paint = !tab.selected.has(entry.path)
    paintRow(entry, paint)
    if (!isActive) {
      app.activePane = paneIdx
      updateTitle()
    }
    window.addEventListener('pointerup', () => { paint = null; box?.focus() }, { once: true })
  }

  function aux(e: MouseEvent, entry: Entry) {
    if (e.button === 1 && entry.isDir) {
      e.preventDefault()
      openEntry(tab, entry, 'tab')
    }
  }

  // ---------------------------------------------------------------- context menus

  const err = (x: unknown) => toast(String(x), 'error')
  const k = (id: string) => shortcutFor(id)

  /** The worker's English errors, in the UI language */
  const SHELL_ERR: Record<string, 'shellExpired' | 'shellUnavailable'> = {
    'This menu has expired': 'shellExpired',
    "This item isn't available here": 'shellUnavailable',
  }
  const shellErr = (e: unknown) => (SHELL_ERR[String(e)] ? toast(t(SHELL_ERR[String(e)]), 'error') : err(e))

  /** Append the Windows shell's own items to the menu just opened, once they load (about half a second). */
  function addShellItems(paths: string[], background: boolean) {
    const m = app.menu
    if (!isWin || !settings.shellItems || !m || !paths.length) return
    const at = m.items.length
    m.items.push('sep', { label: t('shellLoading'), disabled: true })
    let token = 0
    let invoking = false
    // Once an item runs, its invoke sends the close: two separate commands could reach the worker out of order
    m.onclose = () => {
      if (token && !invoking) api.shellMenuClose(token)
    }
    const toItem = (s: ShellItem): MenuItem =>
      s.sep ? 'sep'
      : s.items.length ? { label: s.label, img: s.icon ?? undefined, items: s.items.map(toItem) }
      : { label: s.label, img: s.icon ?? undefined, run: () => {
          invoking = true
          api.shellMenuInvoke(token, s.id).catch(shellErr).finally(() => api.shellMenuClose(token))
        } }
    api.shellMenuItems(paths, background).then(
      (r) => {
        token = r.token
        if (app.menu !== m) return api.shellMenuClose(token) // closed while loading
        m.items.splice(at, 2, ...(r.items.length ? ['sep' as const, ...r.items.map(toItem)] : []))
      },
      // e.g. a selection spanning folders (search results): "More options" says why
      () => app.menu === m && m.items.splice(at, 2),
    )
  }

  function rowMenu(e: MouseEvent, entry: Entry) {
    e.preventDefault()
    e.stopPropagation()
    app.activePane = paneIdx
    if (!tab.selected.has(entry.path)) selectOnly(tab, entry.path)
    // Shift+right-click: Explorer's full menu, like Windows 11
    if (e.shiftKey && isWin && !isTrash) return nativeMenu(tab, e.clientX, e.clientY, true)
    const sel = targetEntries(tab)
    const one = sel.length === 1 ? sel[0] : null
    const more: MenuItem[] = isWin ? ['sep', { label: t('moreOptions'), icon: 'dots', hint: k('moreOptions'), run: () => nativeMenu(tab, e.clientX, e.clientY) }] : []
    const items: MenuItem[] = []
    if (isTrash) {
      items.push(
        { label: t('restore'), icon: 'refresh', run: () => restoreItems(tab) },
        { label: t('deletePermanent'), icon: 'trashX', hint: 'Del', danger: true, run: () => purgeItems(tab) },
        'sep',
        { label: t('copyName'), icon: 'text', run: () => copyText(sel.map((x) => x.name).join('\n')) },
      )
      app.menu = { x: e.clientX, y: e.clientY, items, search: true }
      return
    }
    if (isDrives) {
      items.push(
        { label: t('open'), icon: 'open', run: () => openEntry(tab, entry) },
        { label: t('openNewTab'), icon: 'tab', run: () => openEntry(tab, entry, 'tab') },
        { label: t('openOther'), icon: 'split', run: () => openEntry(tab, entry, 'other') },
        'sep',
        { label: t('copyPath'), icon: 'link', run: () => copyText(entry.path) },
        ...more,
      )
      app.menu = { x: e.clientX, y: e.clientY, items, search: true }
      return
    }
    items.push({ label: t('open'), icon: 'open', hint: 'Enter', run: () => sel.forEach((x) => openEntry(tab, x)) })
    if (one?.isDir) {
      items.push(
        { label: t('openNewTab'), icon: 'tab', hint: 'Ctrl+Enter', run: () => openEntry(tab, one, 'tab') },
        { label: t('openIn'), icon: 'split', items: [
          { label: t('openOther'), icon: 'split', run: () => openEntry(tab, one, 'other') },
          { label: t('newWindow'), icon: 'open', run: () => openWindow(one.path) },
          { label: t('openTerminal'), icon: 'terminal', run: () => api.terminal(one.path).catch(err) },
        ] },
      )
    }
    if (one && !one.isDir) items.push({ label: t('openWith'), icon: 'app', run: () => api.openWith(one.path).catch(err) })
    if (tab.searchActive && one) {
      items.push({ label: t('location'), icon: 'folder', run: () => openEntry(tab, { ...one, isDir: true, path: parent(one.path) ?? one.path }) })
    }
    items.push(
      'sep',
      { label: t('cut'), icon: 'cut', hint: k('cut'), run: () => copyToClipboard(tab, 'cut') },
      { label: t('copy'), icon: 'copy', hint: k('copy'), run: () => copyToClipboard(tab, 'copy') },
    )
    if (one?.isDir && clipboard.paths.length) {
      items.push({ label: t('paste'), icon: 'paste', hint: k('paste'), run: () => transfer(clipboard.mode === 'cut' ? 'move' : 'copy', [...clipboard.paths], one.path).then((ok) => { if (ok && clipboard.mode === 'cut') clipboard.paths = [] }) })
    }
    if (!tab.searchActive) items.push({ label: t('duplicate'), icon: 'duplicate', hint: k('duplicate'), run: () => duplicate(tab) })
    if (settings.paneCount > 1) {
      items.push(
        { label: t('copyToOther'), icon: 'copy', hint: k('copyToOther'), run: () => transfer('copy', targets(tab), otherPane().tab.path) },
        { label: t('moveToOther'), icon: 'split', hint: k('moveToOther'), run: () => transfer('move', targets(tab), otherPane().tab.path) },
      )
    }
    if (sel.some((x) => x.ext === 'zip')) items.push({ label: t('extract'), icon: 'extract', run: () => extractItems(tab) })
    const marked = one?.isDir && bookmarks.some((b) => samePath(b.path, one.path))
    items.push(
      'sep',
      { label: sel.length > 1 ? t('bulkRename') : t('rename'), icon: 'rename', hint: 'F2', run: () => startRename(tab) },
      { label: t('delete'), icon: 'trash', hint: 'Del', run: () => deleteItems(tab, false) },
      'sep',
      { label: t('copyPath'), icon: 'link', hint: k('copyPath'), run: () => copyText(targets(tab).join('\n')) },
      // rarer actions; the menu's search box still finds them
      { label: t('moreItems'), icon: 'dots', items: [
        { label: t('copyName'), icon: 'text', hint: k('copyName'), run: () => copyText(sel.map((x) => x.name).join('\n')) },
        { label: t('compress'), icon: 'zip', run: () => compressItems(tab) },
        ...(one?.isDir ? [{ label: t(marked ? 'bookmarkRemove' : 'bookmarkAdd'), icon: 'star', run: () => toggleBookmark(one.path) } as MenuItem] : []),
        'sep',
        { label: t('deletePermanent'), icon: 'trashX', hint: 'Shift+Del', danger: true, run: () => deleteItems(tab, true) },
      ] },
      { label: t('properties'), icon: 'info', hint: 'Alt+Enter', run: () => showProps(entry) },
      ...more,
    )
    app.menu = { x: e.clientX, y: e.clientY, items, search: true }
    addShellItems(targets(tab), false)
  }

  function sortItem(key: SortKey, label: Parameters<typeof t>[0]): MenuItem {
    return { label: t(label), checked: tab.sortKey === key, run: () => setSort(tab, key, key === 'name' || key === 'type' ? 1 : -1) }
  }

  function bgMenu(e: MouseEvent) {
    e.preventDefault()
    app.activePane = paneIdx
    tab.selected = new Set()
    if (isDrives) return
    if (isTrash) {
      app.menu = { x: e.clientX, y: e.clientY, items: [
        { label: t('emptyBin'), icon: 'trashX', danger: true, run: () => purgeItems(tab, true) },
        { label: t('refresh'), icon: 'refresh', hint: 'F5', run: () => refresh(tab) },
      ], search: true }
      return
    }
    const group = (g: GroupBy): MenuItem => ({ label: t(GROUP_LABEL[g]), checked: groupOf(tab) === g, run: () => setGroup(tab, g) })
    const view = (v: ViewMode, label: Parameters<typeof t>[0], id: string): MenuItem => ({ label: t(label), checked: mode === v, hint: k(id), run: () => setView(tab, v) })
    const scope = folderScope(tab)
    const items: MenuItem[] = [
      { label: t('paste'), icon: 'paste', hint: k('paste'), run: () => paste(tab) },
      ...(isWin && clipboard.paths.length ? [{ label: t('pasteShortcut'), icon: 'link', run: () => pasteShortcuts(tab) } as MenuItem] : []),
      { label: t('newMenu'), icon: 'plus', items: [
        { label: t('newFolder'), icon: 'folderPlus', hint: k('newFolder'), run: () => newFolder(tab) },
        { label: t('newFile'), icon: 'file', hint: k('newFile'), run: () => newFile(tab) },
      ] },
      'sep',
      { label: t('view'), icon: 'eye', items: [
        view('details', 'viewDetails', 'viewDetails'),
        view('tree', 'viewTree', 'viewTree'),
        view('list', 'viewList', 'viewList'),
        view('grid', 'viewGrid', 'viewGrid'),
        'sep',
        { label: t('folderView'), checked: scope === 'this' || scope === 'sub', hint: scope === 'this' ? t('folderViewThisShort') : scope === 'sub' ? t('folderViewSubShort') : undefined, run: () => cycleFolderView(tab) },
        'sep',
        { label: t('zoomIn'), hint: k('zoomIn'), run: () => zoomBy(0.25) },
        { label: t('zoomOut'), hint: k('zoomOut'), run: () => zoomBy(-0.25) },
        { label: t('zoomReset'), hint: k('zoomReset'), run: () => setZoom(tab, 1) },
        'sep',
        { label: t('toggleHidden'), checked: settings.showHidden, hint: k('toggleHidden'), run: () => (settings.showHidden = !settings.showHidden) },
        { label: t('showExt'), checked: settings.showExt, run: () => (settings.showExt = !settings.showExt) },
        { label: t('toggleFiles'), checked: settings.showFiles, run: () => (settings.showFiles = !settings.showFiles || !settings.showFolders) },
        { label: t('toggleFolders'), checked: settings.showFolders, run: () => (settings.showFolders = !settings.showFolders || !settings.showFiles) },
        { label: t('showCheckboxes'), checked: settings.checkboxes, run: () => (settings.checkboxes = !settings.checkboxes) },
        { label: t('fitColumns'), hint: k('fitColumns'), run: fitColumns },
      ] },
      { label: t('sortBy'), icon: 'sort', items: [
        sortItem('name', 'name'), sortItem('modified', 'modified'), sortItem('created', 'created'), sortItem('type', 'type'), sortItem('size', 'size'),
        'sep',
        { label: t('ascending'), checked: tab.sortDir === 1, run: () => setSort(tab, tab.sortKey, 1) },
        { label: t('descending'), checked: tab.sortDir === -1, run: () => setSort(tab, tab.sortKey, -1) },
      ] },
      { label: t('groupBy'), icon: 'group', items: [
        group('none'), group('type'), group('name'), group('size'), group('date'), group('created'),
        'sep',
        { label: t('collapseGroups'), run: () => collapseGroups(tab, true) },
        { label: t('expandGroups'), run: () => collapseGroups(tab, false) },
      ] },
      { label: t('layout'), icon: 'layout', items: [
        { label: t('splitRight'), icon: 'split', hint: k('splitRight'), run: () => splitPane('row') },
        { label: t('splitDown'), icon: 'layout', hint: k('splitDown'), run: () => splitPane('col') },
        ...(settings.paneCount > 1 ? [
          { label: t('evenPanes'), run: evenPanes },
          { label: t('closePane'), icon: 'close', run: () => closePane(paneIdx) },
        ] as MenuItem[] : []),
        'sep',
        ...[1, 2, 3, 4].map((n): MenuItem => ({
        label: t(('layout' + n) as Parameters<typeof t>[0]), checked: settings.paneCount === n, hint: k('layout' + n), run: () => setPaneCount(n),
        })),
      ] },
      { label: t('selectMenu'), icon: 'select', items: [
        { label: t('selectAll'), icon: 'select', hint: k('selectAll'), run: () => selectAll(tab) },
        { label: t('selectPattern'), hint: k('selectPattern'), run: () => selectByPattern(tab) },
        { label: t('invertSelection'), hint: k('invertSelection'), run: () => invertSelection(tab) },
      ] },
      'sep',
      { label: t('refresh'), icon: 'refresh', hint: 'F5', run: () => refresh(tab) },
      { label: t('openTerminal'), icon: 'terminal', hint: k('openTerminal'), run: () => api.terminal(tab.path).catch(err) },
      { label: t('copyPath'), icon: 'link', run: () => copyText(tab.path) },
      ...(isWin ? ['sep', { label: t('moreOptions'), icon: 'dots', run: () => nativeMenu(tab, e.clientX, e.clientY, false, true) }] as MenuItem[] : []),
    ]
    app.menu = { x: e.clientX, y: e.clientY, items, search: true }
    addShellItems([tab.path], true)
  }

  // ---------------------------------------------------------------- columns

  function sortBy(k: SortKey) {
    if (tab.sortKey === k) tab.sortDir = tab.sortDir === 1 ? -1 : 1
    else {
      tab.sortKey = k
      tab.sortDir = k === 'name' || k === 'type' || k === 'location' ? 1 : -1
    }
    rememberView(tab)
  }


  function resizeCol(e: PointerEvent, key: keyof typeof settings.cols) {
    e.preventDefault()
    e.stopPropagation()
    const x0 = e.clientX
    const w0 = settings.cols[key]
    const mv = (ev: PointerEvent) => (settings.cols[key] = Math.max(60, Math.min(600, w0 - (ev.clientX - x0))))
    window.addEventListener('pointermove', mv)
    window.addEventListener('pointerup', () => window.removeEventListener('pointermove', mv), { once: true })
  }

  /** Size the date / type / size / folder columns to their widest visible text. */
  function fitColumns() {
    const ctx = document.createElement('canvas').getContext('2d')
    if (!ctx || grid) return
    const css = getComputedStyle(box)
    ctx.font = `${parseFloat(css.fontSize) * 0.93}px ${css.fontFamily}`
    const w = (texts: string[], min: number) => Math.min(600, Math.max(min, ...texts.map((x) => Math.ceil(ctx.measureText(x).width) + 22)))
    const v = tab.view
    settings.cols.modified = w(v.map((e) => formatDate(e.modified, settings.lang)), 70)
    settings.cols.type = w(v.map(typeLabel), 60)
    settings.cols.size = w(v.map(sizeLabel), 60)
    // Header text included: counts are short, the Khmer header is not
    if (showCounts) {
      settings.cols.dirs = w([t('folders'), ...v.map((e) => countLabel(e, 'dirs'))], 60)
      settings.cols.files = w([t('files'), ...v.map((e) => countLabel(e, 'files'))], 60)
    }
    if (tab.searchActive) settings.cols.location = w(v.map((e) => parent(e.path) ?? ''), 90)
  }

  const typeLabel = (e: Entry) =>
    isDrives ? t('drive') : e.isDir ? t('fileFolder') : e.ext ? t('fileOf', { ext: e.ext.toUpperCase() }) : ''

  function sizeLabel(e: Entry) {
    if (isDrives) {
      const d = driveMap.get(e.path)
      return d ? t('free', { x: formatSize(d.free), y: formatSize(d.total) }) : ''
    }
    if (e.isDir) {
      const s = tab.dirSizes.get(e.path)
      return s == null ? '' : formatSize(s.size)
    }
    return formatSize(e.size)
  }

  /** Folders / Files column text: counts once calculated, `--` before; files show nothing. */
  function countLabel(e: Entry, k: 'dirs' | 'files') {
    if (!e.isDir) return ''
    const s = tab.dirSizes.get(e.path)
    return s ? formatCount(s[k]) : '--'
  }

  // ---------------------------------------------------------------- inline rename

  function renameInput(node: HTMLInputElement, name: string) {
    node.value = name
    tick().then(() => {
      node.focus()
      const dot = name.lastIndexOf('.')
      node.setSelectionRange(0, dot > 0 && !tab.view.find((x) => x.path === tab.renaming)?.isDir ? dot : name.length)
    })
  }
  async function renameKey(e: KeyboardEvent, entry: Entry) {
    e.stopPropagation()
    if (e.key === 'Tab') {
      e.preventDefault()
      const v = tab.view
      const next = v[v.findIndex((x) => x.path === entry.path) + (e.shiftKey ? -1 : 1)]
      await commitRename(tab, entry.path, (e.target as HTMLInputElement).value)
      if (next && tab.view.some((x) => x.path === next.path)) {
        selectOnly(tab, next.path)
        tab.renaming = next.path
        tab.scrollToFocus++
      }
    } else if (e.key === 'Enter') commitRename(tab, entry.path, (e.target as HTMLInputElement).value)
    else if (e.key === 'Escape') {
      tab.renaming = null
      ui.focusList[paneIdx]()
    }
  }
  function renameBlur(e: FocusEvent, entry: Entry) {
    if (tab.renaming === entry.path) commitRename(tab, entry.path, (e.target as HTMLInputElement).value)
  }

  const kindFor = (e: Entry) => (isDrives ? 'drive' : kindOf(e))

  // Flash jump labels shown in this pane: path -> label
  const hints = $derived.by(() => {
    const f = app.flash
    if (!f) return null
    const m = new Map<string, string>()
    for (const [label, it] of f.hints) if (it.pane === paneIdx && label.startsWith(f.typed)) m.set(it.path, label)
    return m
  })
  const sortMark = (k: SortKey) => (tab.sortKey === k ? (tab.sortDir === 1 ? '▲' : '▼') : '')
</script>

<!-- svelte-ignore a11y_no_static_element_interactions, a11y_no_noninteractive_tabindex -->
<div
  class="list"
  class:inactive={!isActive}
  class:dim={settings.dimInactive}
  class:grid
  class:zebra={listMode}
  bind:this={box}
  tabindex="0"
  onscroll={onScroll}
  onpointerdown={bgDown}
  oncontextmenu={bgMenu}
  data-drop={!isDrives && !tab.searchActive ? tab.path : undefined}
  style="--rowh:{rowH}px; --tilew:{tileW}px; --tileh:{tileH}px; --c-mod:{settings.cols.modified}px; --c-type:{settings.cols.type}px; --c-size:{settings.cols.size}px; --c-loc:{settings.cols.location}px; --c-dirs:{settings.cols.dirs}px; --c-files:{settings.cols.files}px; --tpl:{tpl}"
>
  {#if !grid}
    <!-- the resize handle on each cell's left edge also draws the separator before it -->
    {#snippet head(label: string, key: SortKey | null, col: keyof typeof settings.cols | null, num = false)}
      <div class="cell" class:num>
        {#if col}<span class="rz" onpointerdown={(e) => resizeCol(e, col)}></span>{/if}
        {#if key}
          <button class="hl" onclick={() => sortBy(key)} title={label}><span class="ellipsis">{label}</span><i>{sortMark(key)}</i></button>
        {:else}
          <span class="hl" title={label}><span class="ellipsis">{label}</span></span>
        {/if}
        {#if key === 'type' && !isDrives}
          <button
            class="funnel"
            class:on={tab.hiddenTypes.size > 0}
            onclick={(e) => { const r = e.currentTarget.parentElement!.getBoundingClientRect(); typesPopup({ x: r.left, y: r.bottom }) }}
            title={withKey(t('typesPopup'), 'typesPopup')}
            aria-label={t('typesPopup')}
          ><span><Glyph name="funnel" size={16} /></span></button>
        {/if}
      </div>
    {/snippet}
    <div class="header row" class:loc={showLocation} style="height:{baseRow}px">
      {#if pick}
        <div class="cell">
          <input
            type="checkbox"
            class="pick"
            checked={picked > 0 && picked === tab.view.length}
            {@attach (n) => { n.indeterminate = picked > 0 && picked < tab.view.length }}
            disabled={!tab.view.length}
            onmousedown={(e) => e.preventDefault()}
            onclick={() => { if (picked === tab.view.length) tab.selected = new Set(); else selectAll(tab); box?.focus() }}
            aria-label={t('selectAll')}
            title={t('selectAll')}
          />
        </div>
      {/if}
      {@render head(t('name'), 'name', null)}
      {#if showLocation}{@render head(t(isTrash ? 'originalLocation' : 'location'), 'location', 'location')}{/if}
      {#if showDate}{@render head(t(isTrash ? 'dateDeleted' : 'modified'), 'modified', 'modified')}{/if}
      {#if showType}{@render head(t('type'), 'type', 'type')}{/if}
      {#if showCounts}
        {@render head(t('folders'), null, 'dirs', true)}
        {@render head(t('files'), null, 'files', true)}
      {/if}
      {@render head(t('size'), 'size', 'size', true)}
    </div>
  {/if}

  {#key tab.path}
  <div class="spacer" bind:this={spacerEl} style="height:{rowCount * itemH}px; --rows:{rowCount * itemH}px">
    {#if marquee}<div class="marquee" class:fade={marquee.fade} style="left:{marquee.x}px; top:{marquee.y}px; width:{marquee.w}px; height:{marquee.h}px"></div>{/if}
    {#each visible as row, i (isHeader(row) ? '\u0000' + row.group : row.path)}
      {@const idx = start * cols + i}
      {#if isHeader(row)}
        {@const g = row.group}
        <button class="row group" class:closed={row.closed} style="transform:translateY({idx * rowH}px)" onclick={() => toggleGroup(g)} onpointerdown={(e) => e.stopPropagation()}>
          <span class="chev"><Glyph name="chevron" size={11} /></span><span>{row.group}</span><span class="gn">{row.n}</span><span class="gl"></span>
        </button>
      {:else}
      {@const entry = row}
      {@const hint = hints?.get(entry.path)}
      {@const sel = tab.selected.has(entry.path)}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        class={grid ? 'tile' : 'row item'}
        class:lt={listMode}
        class:loc={showLocation}
        class:sel
        class:alt={settings.altRows && !grid && idx % 2 === 1}
        class:focus={tab.focus === entry.path && isActive}
        class:cut={cutSet.has(entry.path)}
        class:hidden={entry.hidden}
        class:droptarget={app.drag?.target === entry.path}
        style={grid
          ? `transform:translate(${(idx % cols) * tileW + 6}px,${Math.floor(idx / cols) * tileH}px)`
          : `transform:translateY(${idx * rowH}px)`}
        data-drop={entry.isDir && !isDrives && !isTrash ? entry.path : undefined}
        onpointerdown={(e) => down(e, entry)}
        onmousedown={(e) => pressOpen(e, entry)}
        onpointerenter={() => { if (paint !== null) paintRow(entry, paint) }}
        onauxclick={(e) => aux(e, entry)}
        oncontextmenu={(e) => rowMenu(e, entry)}
        title={grid ? entry.name : undefined}
      >
        {#if hint}<span class="flash"><b>{hint.slice(0, app.flash?.typed.length)}</b>{hint.slice(app.flash?.typed.length)}</span>{/if}
        {#if grid && listMode}
          <FileIcon {entry} kind={kindFor(entry)} size={Math.round(settings.fontSize * 1.35 * Math.max(1, zoom))} />
          {#if tab.renaming === entry.path}
            <input class="rename" use:renameInput={entry.name} onkeydown={(e) => renameKey(e, entry)} onblur={(e) => renameBlur(e, entry)} onpointerdown={(e) => e.stopPropagation()} />
          {:else}
            <span class="ellipsis lname">{shown(entry)}</span>
            {#if entry.isDir && sizesShown}
              {@const n = tab.dirSizes.get(entry.path)}
              <!-- what's inside: folders and files, counted with the folder sizes -->
              <span class="lcount" title="{t('folders')}: {n?.dirs ?? '--'} · {t('files')}: {n?.files ?? '--'}">
                <Glyph name="folder" size={12} />{n ? formatCount(n.dirs) : '--'}<Glyph name="file" size={12} />{n ? formatCount(n.files) : '--'}
              </span>
            {/if}
          {/if}
        {:else if grid}
          <!-- tile minus its 6px gap and 2 x 6px padding -->
          {@const shell = settings.nativeIcons ? thumb(entry, tileW - 18) : ''}
          <div class="thumb">
            {#if shell === undefined || shell === UNSAFE}
              <FileIcon {entry} kind={kindFor(entry)} size={Math.round(settings.fontSize * 3.6 * zoom)} />
            {:else if shell}
              <img class="shell" src={shell} alt="" decoding="async" draggable="false" />
            {:else if IMAGE_PREVIEW.has(entry.ext)}
              <img src={fileSrc(entry.path)} alt="" loading="lazy" decoding="async" draggable="false" />
            {:else}
              <FileIcon {entry} kind={kindFor(entry)} size={Math.round(settings.fontSize * 3.6 * zoom)} />
            {/if}
          </div>
          {#if tab.renaming === entry.path}
            <input class="rename" use:renameInput={entry.name} onkeydown={(e) => renameKey(e, entry)} onblur={(e) => renameBlur(e, entry)} onpointerdown={(e) => e.stopPropagation()} />
          {:else}
            <div class="tname">{shown(entry)}</div>
          {/if}
          <div class="tsize">{!entry.isDir || isDrives || tab.dirSizes.has(entry.path) ? sizeLabel(entry) : sizesShown ? '--' : ''}</div>
        {:else}
          {#if pick}
            <div class="cell box">
              <!-- the press sets the state (and starts a drag across checkboxes); the click only keeps the keyboard path -->
              <input type="checkbox" class="pick" checked={sel} onpointerdown={(e) => paintStart(e, entry)} onmousedown={(e) => e.preventDefault()} onclick={(e) => { e.stopPropagation(); if (e.detail) e.preventDefault(); else toggleOne(entry); box?.focus() }} aria-label={entry.name} />
            </div>
          {/if}
          <div class="cell name">
            {#if tree}
              <span class="indent" style="width:{depthOf(entry) * 18}px"></span>
              {#if entry.isDir}
                <button class="twisty" class:open={tab.treeOpen.has(entry.path)} onpointerdown={(e) => e.stopPropagation()} onclick={(e) => { e.stopPropagation(); toggleTree(tab, entry) }} aria-label={entry.name}><Glyph name="chevron" size={11} /></button>
              {:else}
                <span class="twisty"></span>
              {/if}
            {/if}
            <FileIcon {entry} kind={kindFor(entry)} size={Math.round(settings.fontSize * 1.35 * Math.max(1, zoom))} />
            {#if tab.renaming === entry.path}
              <input class="rename" use:renameInput={entry.name} onkeydown={(e) => renameKey(e, entry)} onblur={(e) => renameBlur(e, entry)} onpointerdown={(e) => e.stopPropagation()} />
            {:else}
              {@const parts = splitName(shown(entry))}
              {#if parts}
                <span class="nm" title={entry.name}><span class="ellipsis">{parts[0]}</span><span class="tail">{parts[1]}</span></span>
              {:else}
                <span class="ellipsis">{shown(entry)}</span>
              {/if}
              {#if entry.isLink}<span class="badge">↪</span>{/if}
            {/if}
          </div>
          {#if showLocation}
            {@const loc = entry.origin ?? parent(entry.path) ?? ''}
            <div class="cell dim ellipsis" title={loc}>{loc}</div>
          {/if}
          {#if showDate}<div class="cell dim ellipsis">{formatDate(entry.modified, settings.lang)}</div>{/if}
          {#if showType}<div class="cell dim ellipsis">{typeLabel(entry)}</div>{/if}
          {#if showCounts}
            <div class="cell dim num ellipsis">{countLabel(entry, 'dirs')}</div>
            <div class="cell dim num ellipsis">{countLabel(entry, 'files')}</div>
          {/if}
          <div class="cell dim num ellipsis">
            {#if isDrives && driveMap.get(entry.path)}
              {@const d = driveMap.get(entry.path)!}
              {@const used = d.total ? 100 - (d.free / d.total) * 100 : 0}
              <span class="usage" class:full={used >= 90} title="{Math.round(used)}%"><span style="width:{used}%"></span></span>
            {/if}
            {sizeLabel(entry)}
          </div>
        {/if}
      </div>
      {/if}
    {/each}
  </div>
  {/key}

  {#if !tab.view.length}
    <div class="empty">
      {#if tab.loading || tab.searchRunning}
        …
      {:else if tab.error}
        {tab.error}
      {:else if tab.filter || tab.searchActive}
        {t('noMatch')}
      {:else}
        {t(isTrash ? 'binEmpty' : 'emptyFolder')}
      {/if}
    </div>
  {/if}
</div>

<style>
  .list {
    position: relative;
    flex: 1;
    overflow-x: hidden;
    overflow-y: auto;
    outline: none;
    contain: strict;
  }
  .spacer {
    position: relative;
    min-height: 100%;
    /* a newly opened folder fades in rather than swapping in one frame */
    animation: fade-in 0.12s ease-out;
  }
  .row {
    display: grid;
    grid-template-columns: var(--tpl);
    align-items: center;
    height: var(--rowh);
    padding: 0 10px;
    column-gap: 8px;
  }
  .header {
    position: sticky;
    top: 0;
    z-index: 2;
    background: var(--panel);
    border-bottom: 1px solid var(--border);
    color: var(--text2);
    font-size: 0.92em;
  }
  /* not overflow:hidden: the resize handle reaches into the gap before the cell */
  .header .cell {
    position: relative;
    height: 100%;
    display: flex;
    align-items: center;
  }
  .hl {
    flex: 1;
    min-width: 0;
    height: 100%;
    display: flex;
    align-items: center;
    gap: 4px;
    text-align: left;
    overflow: hidden;
  }
  button.hl:hover {
    color: var(--text);
  }
  /* generous line box so stacked Khmer glyphs are not clipped by the ellipsis */
  .hl .ellipsis {
    line-height: 2.2;
  }
  /* sort arrow at the right end of the cell */
  .header i {
    margin-left: auto;
    flex: none;
    font-style: normal;
    font-size: 0.7em;
    color: var(--accent);
  }
  .header .num .ellipsis {
    margin-left: auto;
  }
  .header .num i {
    margin-left: 0;
  }
  /* Type filter toggle (list-toolbar style, sized to the header): grey circle on hover, accent when a type is hidden */
  .funnel {
    width: 28px;
    height: 100%;
    flex: none;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--text3);
  }
  .funnel span {
    width: 26px;
    height: 26px;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .funnel:hover span {
    background: var(--hover);
  }
  .funnel.on {
    color: var(--accent);
  }
  .funnel.on span {
    background: color-mix(in srgb, var(--accent) 15%, transparent);
  }
  /* 8px handle centred on the 8px column gap; its line is the header separator */
  .rz {
    position: absolute;
    left: -8px;
    top: 0;
    bottom: 0;
    width: 8px;
    cursor: col-resize;
  }
  .rz::after {
    content: '';
    position: absolute;
    left: 4px;
    top: 25%;
    bottom: 25%;
    width: 1px;
    background: var(--border);
  }
  .item {
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    border-radius: var(--radius);
    margin: 0 4px;
    padding: 0 6px;
  }
  .item:hover,
  .tile:hover {
    background: var(--hover);
  }
  .item.sel,
  .tile.sel {
    background: var(--sel);
  }
  /* List view: full-width stripes behind each row of tiles, only as far as the last row */
  .zebra .spacer {
    background: repeating-linear-gradient(transparent 0 var(--tileh), color-mix(in srgb, var(--text) 3.5%, transparent) var(--tileh) calc(var(--tileh) * 2))
      0 0 / 100% var(--rows) no-repeat;
  }
  .alt:not(.sel):not(:hover) {
    background: color-mix(in srgb, var(--text) 3.5%, transparent);
  }
  :global(.multi) .inactive.dim .spacer {
    opacity: 0.6;
  }
  button.group {
    width: 100%;
    text-align: left;
    cursor: pointer;
  }
  .group .chev {
    display: flex;
    transform: rotate(90deg);
    transition: transform 0.12s;
  }
  .group.closed .chev {
    transform: none;
  }
  .indent {
    flex: none;
  }
  .twisty {
    width: 16px;
    height: 16px;
    flex: none;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 4px;
    color: var(--text3);
    transition: transform 0.12s;
  }
  button.twisty:hover {
    background: var(--bg3);
    color: var(--text);
  }
  .twisty.open {
    transform: rotate(90deg);
  }
  .tile.lt {
    flex-direction: row;
    align-items: center;
    gap: 8px;
    padding: 0 8px;
    height: calc(var(--tileh) - 2px);
    border-radius: var(--radius);
  }
  .lname {
    flex: 1;
    min-width: 0;
    line-height: var(--tileh);
  }
  .lcount {
    flex: none;
    display: flex;
    align-items: center;
    gap: 3px;
    color: var(--text3);
    font-size: 0.85em;
  }
  .lcount :global(svg:last-of-type) {
    margin-left: 5px;
  }
  .box {
    display: flex;
  }
  .pick {
    margin: 0;
    flex: none;
    accent-color: var(--accent);
  }
  .inactive .item.sel,
  .inactive .tile.sel {
    background: var(--sel-inactive);
  }
  .item.focus,
  .tile.focus {
    box-shadow: inset 0 0 0 1px var(--focus);
  }
  .cut {
    opacity: 0.45;
  }
  .group {
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    display: flex;
    gap: 8px;
    padding: 0 14px;
    font-size: 0.86em;
    font-weight: 600;
    color: var(--accent);
  }
  .group span {
    line-height: var(--rowh);
  }
  .group .gn {
    color: var(--text3);
    font-weight: 400;
  }
  .group .gl {
    flex: 1;
    height: 1px;
    align-self: center;
    background: var(--border);
  }
  .nm {
    display: flex;
    min-width: 0;
  }
  .nm .ellipsis,
  .nm .tail {
    white-space: pre;
    line-height: var(--rowh);
  }
  .nm .tail {
    flex: none;
  }
  .flash {
    position: absolute;
    left: 2px;
    top: 50%;
    transform: translateY(-50%);
    z-index: 3;
    padding: 0 5px;
    border-radius: 4px;
    background: #f5c542;
    color: #1a1a1a;
    font: 700 0.85em/1.6 var(--mono);
    text-transform: uppercase;
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.35);
    pointer-events: none;
  }
  .flash b {
    opacity: 0.4;
  }
  .tile .flash {
    top: 6px;
    left: 6px;
    transform: none;
  }
  .droptarget {
    background: var(--sel) !important;
    box-shadow: inset 0 0 0 2px var(--accent) !important;
  }
  .hidden {
    opacity: 0.6;
  }
  .cell {
    min-width: 0;
  }
  .name {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  /* Room for Khmer subscripts / vowel signs: never clip vertically */
  .name .ellipsis {
    line-height: var(--rowh);
  }
  .dim {
    color: var(--text2);
    font-size: 0.93em;
  }
  .num {
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  .badge {
    color: var(--text3);
    font-size: 0.85em;
  }
  /* track visible against every theme's row colour; red when nearly full, like Explorer */
  .usage {
    display: inline-block;
    width: 72px;
    height: 6px;
    border-radius: 3px;
    background: color-mix(in srgb, var(--text) 22%, transparent);
    vertical-align: middle;
    margin-right: 6px;
    overflow: hidden;
  }
  .usage span {
    display: block;
    height: 100%;
    border-radius: 3px;
    background: var(--accent);
  }
  .usage.full span {
    background: var(--danger);
  }
  .rename {
    flex: 1;
    min-width: 0;
    padding: 0 6px;
    height: calc(var(--rowh) - 4px);
  }

  /* grid */
  .grid .spacer {
    margin-top: 6px;
  }
  /* items glide to new places when a filter, sort, resize or zoom moves them (File Pilot's layout animation) */
  .item,
  .tile,
  button.group {
    transition: transform 0.14s ease-out, background-color 0.09s ease-out, box-shadow 0.09s ease-out;
  }
  /* newly shown icons and thumbnails fade in */
  .thumb > :global(*) {
    animation: thumb-in 0.18s ease-out;
  }
  @keyframes thumb-in {
    from {
      opacity: 0;
    }
  }
  .marquee {
    position: absolute;
    z-index: 3;
    pointer-events: none;
    border: 1px solid var(--accent);
    border-radius: 3px;
    background: color-mix(in srgb, var(--accent) 14%, transparent);
    transition: opacity 0.15s ease-out;
  }
  .marquee.fade {
    opacity: 0;
  }
  .tile {
    position: absolute;
    top: 0;
    left: 0;
    width: calc(var(--tilew) - 6px);
    height: calc(var(--tileh) - 6px);
    border-radius: 8px;
    padding: 6px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
  }
  .thumb {
    width: 100%;
    flex: 1;
    min-height: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    border-radius: 6px;
  }
  .thumb img {
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
    border-radius: 4px;
  }
  /* shell thumbnails fill the tile, as in File Pilot */
  .thumb img.shell {
    width: 100%;
    height: 100%;
    border-radius: 0;
  }
  .tname {
    width: 100%;
    text-align: center;
    font-size: 0.92em;
    line-height: 1.75;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    word-break: break-word;
  }
  .tsize {
    flex: none;
    font-size: 0.85em;
    line-height: 1.75;
    color: var(--text3);
    white-space: nowrap;
  }
  .tile .rename {
    width: 100%;
    flex: none;
    height: auto;
  }
  .empty {
    position: absolute;
    inset: 40% 0 auto;
    text-align: center;
    color: var(--text3);
    pointer-events: none;
  }
</style>

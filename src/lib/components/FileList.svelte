<script lang="ts">
  import { onMount, tick } from 'svelte'
  import { api, fileSrc, type Entry } from '../api'
  import { formatDate, formatSize, IMAGE_PREVIEW, kindOf } from '../format'
  import { t } from '../i18n.svelte'
  import { DRIVES, parent } from '../paths'
  import {
    app, clipboard, commitRename, copyText, copyToClipboard, deleteItems, newFile, newFolder,
    openEntry, paste, refresh, selectOnly, selectRange, settings, showProps, startRename, sys,
    targetEntries, targets, toggleBookmark, transfer, otherPane, calcSizes, ui, bookmarks,
    type MenuItem, type SortKey, type Tab, toast,
  } from '../store.svelte'
  import { gridInfo, shortcutFor } from '../commands'
  import { samePath } from '../paths'
  import Icon from './Icon.svelte'

  let { tab, paneIdx }: { tab: Tab; paneIdx: number } = $props()

  let box: HTMLDivElement
  let scrollTop = $state(0)
  let height = $state(400)
  let width = $state(600)

  const isActive = $derived(app.activePane === paneIdx)
  const isDrives = $derived(tab.path === DRIVES)
  const grid = $derived(settings.view === 'grid' && !isDrives)
  const rowH = $derived(Math.round(settings.fontSize * 2.45))
  const tileW = $derived(Math.round(settings.fontSize * 9.2))
  const tileH = $derived(Math.round(settings.fontSize * 10.4))
  const cols = $derived(grid ? Math.max(1, Math.floor((width - 12) / tileW)) : 1)
  const itemH = $derived(grid ? tileH : rowH)
  const rowCount = $derived(Math.ceil(tab.view.length / cols))
  const headerH = $derived(grid ? 0 : rowH)
  const start = $derived(Math.max(0, Math.floor(scrollTop / itemH) - 4))
  const end = $derived(Math.min(rowCount, Math.ceil((scrollTop + height) / itemH) + 4))
  const visible = $derived(tab.view.slice(start * cols, end * cols))
  const cutSet = $derived(clipboard.mode === 'cut' ? new Set(clipboard.paths) : new Set<string>())
  const showLocation = $derived(tab.searchActive && width > 640)
  const showType = $derived(width > 760)
  const showDate = $derived(width > 520)
  const tpl = $derived(
    ['minmax(140px, 1fr)', showLocation && 'var(--c-loc)', showDate && 'var(--c-mod)', showType && 'var(--c-type)', 'var(--c-size)']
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

  // Filtering or new search results: keep the cursor on a visible item
  $effect(() => {
    const v = tab.view
    const f = tab.focus
    if (v.length && (f == null || !v.some((e) => e.path === f))) tab.focus = v[0].path
  })

  // Keep the focused item in view
  $effect(() => {
    tab.scrollToFocus
    const f = tab.focus
    if (!box || f == null) return
    const i = tab.view.findIndex((e) => e.path === f)
    if (i < 0) return
    const row = Math.floor(i / cols)
    const top = row * itemH
    const viewH = box.clientHeight - headerH
    if (top < box.scrollTop) box.scrollTop = top
    else if (top + itemH > box.scrollTop + viewH) box.scrollTop = top + itemH - viewH
  })

  onMount(() => {
    ui.focusList[paneIdx] = () => box?.focus()
    const ro = new ResizeObserver(() => {
      height = box.clientHeight
      width = box.clientWidth
    })
    ro.observe(box)
    return () => ro.disconnect()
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
      if (!isDrives) app.drag = { paths, x: e.clientX, y: e.clientY, target: null, copy: e.ctrlKey }
      press = null
      window.removeEventListener('pointermove', move)
    }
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
    }
  }

  function aux(e: MouseEvent, entry: Entry) {
    if (e.button === 1 && entry.isDir) {
      e.preventDefault()
      openEntry(tab, entry, 'tab')
    }
  }

  // ---------------------------------------------------------------- context menus

  function rowMenu(e: MouseEvent, entry: Entry) {
    e.preventDefault()
    e.stopPropagation()
    app.activePane = paneIdx
    if (!tab.selected.has(entry.path)) selectOnly(tab, entry.path)
    const sel = targetEntries(tab)
    const one = sel.length === 1 ? sel[0] : null
    const k = (id: string) => shortcutFor(id)
    const items: MenuItem[] = []
    if (isDrives) {
      items.push({ label: t('open'), run: () => openEntry(tab, entry) })
      items.push({ label: t('openNewTab'), run: () => openEntry(tab, entry, 'tab') })
      items.push({ label: t('openOther'), run: () => openEntry(tab, entry, 'other') })
      items.push('sep', { label: t('copyPath'), run: () => copyText(entry.path) })
    } else {
      items.push({ label: t('open'), hint: 'Enter', run: () => sel.forEach((x) => openEntry(tab, x)) })
      if (one?.isDir) {
        items.push({ label: t('openNewTab'), hint: 'Ctrl+Enter', run: () => openEntry(tab, one, 'tab') })
        items.push({ label: t('openOther'), run: () => openEntry(tab, one, 'other') })
        items.push({ label: t('openTerminal'), run: () => api.terminal(one.path).catch((x) => toast(String(x), 'error')) })
        const marked = bookmarks.some((b) => samePath(b.path, one.path))
        items.push({ label: t(marked ? 'bookmarkRemove' : 'bookmarkAdd'), run: () => toggleBookmark(one.path) })
      }
      if (one && !one.isDir) items.push({ label: t('openWith'), run: () => api.openWith(one.path).catch((x) => toast(String(x), 'error')) })
      if (tab.searchActive && one) {
        items.push({ label: t('location'), run: () => openEntry(tab, { ...one, isDir: true, path: parent(one.path) ?? one.path }) })
      }
      items.push(
        'sep',
        { label: t('cut'), hint: k('cut'), run: () => copyToClipboard(tab, 'cut') },
        { label: t('copy'), hint: k('copy'), run: () => copyToClipboard(tab, 'copy') },
      )
      if (one?.isDir && clipboard.paths.length) {
        items.push({ label: t('paste'), hint: k('paste'), run: () => transfer(clipboard.mode === 'cut' ? 'move' : 'copy', [...clipboard.paths], one.path).then((ok) => { if (ok && clipboard.mode === 'cut') clipboard.paths = [] }) })
      }
      if (settings.dual) {
        items.push(
          { label: t('copyToOther'), hint: k('copyToOther'), run: () => transfer('copy', targets(tab), otherPane().tab.path) },
          { label: t('moveToOther'), hint: k('moveToOther'), run: () => transfer('move', targets(tab), otherPane().tab.path) },
        )
      }
      items.push(
        'sep',
        { label: t('copyPath'), hint: k('copyPath'), run: () => copyText(targets(tab).join('\n')) },
        { label: t('copyName'), run: () => copyText(sel.map((x) => x.name).join('\n')) },
        'sep',
        { label: sel.length > 1 ? t('bulkRename') : t('rename'), hint: 'F2', run: () => startRename(tab) },
        { label: t('delete'), hint: 'Del', run: () => deleteItems(tab, false) },
        { label: t('deletePermanent'), hint: 'Shift+Del', danger: true, run: () => deleteItems(tab, true) },
        'sep',
        { label: t('reveal'), run: () => api.reveal(entry.path).catch((x) => toast(String(x), 'error')) },
        { label: t('properties'), hint: 'Alt+Enter', run: () => showProps(entry) },
      )
    }
    app.menu = { x: e.clientX, y: e.clientY, items }
  }

  function bgMenu(e: MouseEvent) {
    e.preventDefault()
    app.activePane = paneIdx
    tab.selected = new Set()
    if (isDrives) return
    const k = (id: string) => shortcutFor(id)
    const items: MenuItem[] = [
      { label: t('paste'), hint: k('paste'), run: () => paste(tab) },
      'sep',
      { label: t('newFolder'), hint: k('newFolder'), run: () => newFolder(tab) },
      { label: t('newFile'), hint: k('newFile'), run: () => newFile(tab) },
      'sep',
      { label: t('refresh'), hint: 'F5', run: () => refresh(tab) },
      { label: t('calcSizes'), hint: k('calcSizes'), run: () => calcSizes(tab) },
      { label: settings.view === 'grid' ? t('viewDetails') : t('viewGrid'), run: () => (settings.view = settings.view === 'grid' ? 'details' : 'grid') },
      { label: t('toggleHidden'), hint: k('toggleHidden'), run: () => (settings.showHidden = !settings.showHidden) },
      'sep',
      { label: t('openTerminal'), hint: k('openTerminal'), run: () => api.terminal(tab.path).catch((x) => toast(String(x), 'error')) },
      { label: t('bookmarkAdd'), hint: k('bookmarkAdd'), run: () => toggleBookmark(tab.path) },
      { label: t('copyPath'), run: () => copyText(tab.path) },
    ]
    app.menu = { x: e.clientX, y: e.clientY, items }
  }

  // ---------------------------------------------------------------- columns

  function sortBy(k: SortKey) {
    if (tab.sortKey === k) tab.sortDir = tab.sortDir === 1 ? -1 : 1
    else {
      tab.sortKey = k
      tab.sortDir = k === 'name' || k === 'type' || k === 'location' ? 1 : -1
    }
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

  const typeLabel = (e: Entry) =>
    isDrives ? t('drive') : e.isDir ? t('fileFolder') : e.ext ? t('fileOf', { ext: e.ext.toUpperCase() }) : ''

  function sizeLabel(e: Entry) {
    if (isDrives) {
      const d = driveMap.get(e.path)
      return d ? t('free', { x: formatSize(d.free), y: formatSize(d.total) }) : ''
    }
    if (e.isDir) {
      const s = tab.dirSizes.get(e.path)
      return s == null ? '' : formatSize(s)
    }
    return formatSize(e.size)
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
  function renameKey(e: KeyboardEvent, entry: Entry) {
    e.stopPropagation()
    if (e.key === 'Enter') commitRename(tab, entry.path, (e.target as HTMLInputElement).value)
    else if (e.key === 'Escape') {
      tab.renaming = null
      ui.focusList[paneIdx]()
    }
  }
  function renameBlur(e: FocusEvent, entry: Entry) {
    if (tab.renaming === entry.path) commitRename(tab, entry.path, (e.target as HTMLInputElement).value)
  }

  const kindFor = (e: Entry) => (isDrives ? 'drive' : kindOf(e))
  const sortMark = (k: SortKey) => (tab.sortKey === k ? (tab.sortDir === 1 ? '▲' : '▼') : '')
</script>

<!-- svelte-ignore a11y_no_static_element_interactions, a11y_no_noninteractive_tabindex -->
<div
  class="list"
  class:inactive={!isActive}
  class:grid
  bind:this={box}
  tabindex="0"
  onscroll={onScroll}
  onpointerdown={bgDown}
  oncontextmenu={bgMenu}
  data-drop={!isDrives && !tab.searchActive ? tab.path : undefined}
  style="--rowh:{rowH}px; --tilew:{tileW}px; --tileh:{tileH}px; --c-mod:{settings.cols.modified}px; --c-type:{settings.cols.type}px; --c-size:{settings.cols.size}px; --c-loc:{settings.cols.location}px; --tpl:{tpl}"
>
  {#if !grid}
    <div class="header row" class:loc={showLocation}>
      <button class="cell name" onclick={() => sortBy('name')}>{t('name')} <i>{sortMark('name')}</i></button>
      {#if showLocation}
        <button class="cell" onclick={() => sortBy('location')}><span class="rz" onpointerdown={(e) => resizeCol(e, 'location')}></span>{t('location')} <i>{sortMark('location')}</i></button>
      {/if}
      {#if showDate}
        <button class="cell" onclick={() => sortBy('modified')}><span class="rz" onpointerdown={(e) => resizeCol(e, 'modified')}></span>{t('modified')} <i>{sortMark('modified')}</i></button>
      {/if}
      {#if showType}
        <button class="cell" onclick={() => sortBy('type')}><span class="rz" onpointerdown={(e) => resizeCol(e, 'type')}></span>{t('type')} <i>{sortMark('type')}</i></button>
      {/if}
      <button class="cell num" onclick={() => sortBy('size')}><span class="rz" onpointerdown={(e) => resizeCol(e, 'size')}></span>{t('size')} <i>{sortMark('size')}</i></button>
    </div>
  {/if}

  <div class="spacer" style="height:{rowCount * itemH}px">
    {#each visible as entry, i (entry.path)}
      {@const idx = start * cols + i}
      {@const sel = tab.selected.has(entry.path)}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        class={grid ? 'tile' : 'row item'}
        class:loc={showLocation}
        class:sel
        class:focus={tab.focus === entry.path && isActive}
        class:cut={cutSet.has(entry.path)}
        class:hidden={entry.hidden}
        class:droptarget={app.drag?.target === entry.path}
        style={grid
          ? `transform:translate(${(idx % cols) * tileW + 6}px,${Math.floor(idx / cols) * tileH}px)`
          : `transform:translateY(${idx * rowH}px)`}
        data-drop={entry.isDir && !isDrives ? entry.path : undefined}
        onpointerdown={(e) => down(e, entry)}
        ondblclick={() => openEntry(tab, entry)}
        onauxclick={(e) => aux(e, entry)}
        oncontextmenu={(e) => rowMenu(e, entry)}
        title={grid ? entry.name : undefined}
      >
        {#if grid}
          <div class="thumb">
            {#if IMAGE_PREVIEW.has(entry.ext)}
              <img src={fileSrc(entry.path)} alt="" loading="lazy" decoding="async" draggable="false" />
            {:else}
              <Icon kind={kindFor(entry)} size={Math.round(settings.fontSize * 3.6)} />
            {/if}
          </div>
          {#if tab.renaming === entry.path}
            <input class="rename" use:renameInput={entry.name} onkeydown={(e) => renameKey(e, entry)} onblur={(e) => renameBlur(e, entry)} onpointerdown={(e) => e.stopPropagation()} />
          {:else}
            <div class="tname">{entry.name}</div>
          {/if}
        {:else}
          <div class="cell name">
            <Icon kind={kindFor(entry)} size={Math.round(settings.fontSize * 1.35)} />
            {#if tab.renaming === entry.path}
              <input class="rename" use:renameInput={entry.name} onkeydown={(e) => renameKey(e, entry)} onblur={(e) => renameBlur(e, entry)} onpointerdown={(e) => e.stopPropagation()} />
            {:else}
              <span class="ellipsis">{entry.name}</span>
              {#if entry.isLink}<span class="badge">↪</span>{/if}
            {/if}
          </div>
          {#if showLocation}
            <div class="cell dim ellipsis" title={parent(entry.path) ?? ''}>{parent(entry.path)}</div>
          {/if}
          {#if showDate}<div class="cell dim ellipsis">{formatDate(entry.modified, settings.lang)}</div>{/if}
          {#if showType}<div class="cell dim ellipsis">{typeLabel(entry)}</div>{/if}
          <div class="cell dim num ellipsis">
            {#if isDrives && driveMap.get(entry.path)}
              {@const d = driveMap.get(entry.path)!}
              <span class="usage"><span style="width:{d.total ? 100 - (d.free / d.total) * 100 : 0}%"></span></span>
            {/if}
            {sizeLabel(entry)}
          </div>
        {/if}
      </div>
    {/each}
  </div>

  {#if !tab.view.length}
    <div class="empty">
      {#if tab.loading || tab.searchRunning}
        …
      {:else if tab.error}
        {tab.error}
      {:else if tab.filter || tab.searchActive}
        {t('noMatch')}
      {:else}
        {t('emptyFolder')}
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
  .header .cell {
    position: relative;
    text-align: left;
    height: 100%;
    display: flex;
    align-items: center;
    gap: 4px;
    white-space: nowrap;
    overflow: hidden;
  }
  .header .cell:hover {
    color: var(--text);
  }
  .header i {
    font-style: normal;
    font-size: 0.7em;
    color: var(--accent);
  }
  .header .num {
    justify-content: flex-end;
  }
  .rz {
    position: absolute;
    left: -6px;
    top: 0;
    bottom: 0;
    width: 8px;
    cursor: col-resize;
  }
  .rz::after {
    content: '';
    position: absolute;
    left: 3px;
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
  .usage {
    display: inline-block;
    width: 56px;
    height: 5px;
    border-radius: 3px;
    background: var(--bg3);
    vertical-align: middle;
    margin-right: 6px;
    overflow: hidden;
  }
  .usage span {
    display: block;
    height: 100%;
    background: var(--accent);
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

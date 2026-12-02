<script lang="ts">
  import { onMount, tick } from 'svelte'
  import { t } from '../i18n.svelte'
  import { DRIVES, TRASH, basename, crumbs, isRoot, samePath } from '../paths'
  import {
    addTab, app, closeTab, closeTabs, copyText, duplicateTab, goBack, goForward, goToHistory, goToInput, goUp, moveTab, navigate, panes,
    reopenTab, closedTabs, type MenuItem, splitPane, closePane, movePane, bookmarks, folderScope, inheritedFrom, restoreView, setDefaultView,
    setFolderScope, toggleBookmark, selectTab, settings, startSearch, stopSearch, topPanes, ui, updateTitle, viewOf, viewLabel, viewChanged, zoomOf, type Pane,
  } from '../store.svelte'
  import FileList from './FileList.svelte'
  import { dockAt } from '../layout'
  import { commandItem, foldersPopup, mainMenu, runCommand, withKey } from '../commands'
  import { formatSize } from '../format'
  import Glyph, { type GlyphName } from './Glyph.svelte'
  import Icon from './Icon.svelte'

  let { paneIdx }: { paneIdx: number } = $props()
  const pane: Pane = $derived(panes[paneIdx])
  const tab = $derived(pane.tab)
  const active = $derived(app.activePane === paneIdx)

  // Title bar: the top-left pane holds ☰ and the sidebar toggle while the sidebar is hidden;
  // the top-right pane leaves room for the window controls unless the preview panel owns that corner
  const tops = $derived(settings.split ? topPanes(settings.split) : [paneIdx])
  // only tab rows along the window's top edge act as title bar (drag / double-click maximise)
  const top = $derived(tops.includes(paneIdx))
  const lead = $derived(!settings.sidebar && tops[0] === paneIdx)
  const corner = $derived(!settings.preview && !app.fullscreen && tops[tops.length - 1] === paneIdx)
  const tabGlyph = (p: string): GlyphName => (p === DRIVES ? 'pc' : p === TRASH ? 'trash' : isRoot(p) ? 'drive' : 'folder')

  /** File Pilot's Search Tabs: every pane's tabs (this pane's first), then recently closed ones; type to search */
  function tabList(e: MouseEvent) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const where = (p: string) => (p === DRIVES || p === TRASH ? undefined : p)
    const order = [paneIdx, ...panes.map((_, i) => i).filter((i) => i !== paneIdx && i < settings.paneCount)]
    const open: MenuItem[] = order.flatMap((pi, n) => [
      ...(n > 0 && panes[pi].tabs.length ? ['sep' as const] : []),
      ...panes[pi].tabs.map((tb, i): MenuItem => ({
        label: tb.title, icon: tabGlyph(tb.path), hint: where(tb.path), checked: pi === paneIdx && i === panes[pi].active, run: () => selectTab(pi, i),
      })),
    ])
    // newest first, each folder once
    const seen = new Set<string>()
    const closed = closedTabs.toReversed().filter((p) => !seen.has(p.toLowerCase()) && seen.add(p.toLowerCase())).slice(0, 10)
    const reopen = (p: string): MenuItem => ({
      label: p === DRIVES ? t('thisPC') : p === TRASH ? t('recycleBin') : nameOf(p), icon: 'refresh', hint: where(p),
      run: () => {
        closedTabs.splice(closedTabs.lastIndexOf(p), 1)
        addTab(paneIdx, p)
      },
    })
    app.menu = { x: r.left, y: r.bottom, search: true, placeholder: t('searchTabs'), items: [
      ...open,
      ...(closed.length ? ['sep' as const, { label: t('recentlyClosed'), disabled: true } as MenuItem, ...closed.map(reopen)] : []),
    ] }
  }

  // ---------------------------------------------------------------- address bar
  let editing = $state(false)
  let addrInput: HTMLInputElement | undefined = $state()
  let addrValue = $state('')

  async function editAddress() {
    app.activePane = paneIdx
    addrValue = tab.path === DRIVES || tab.path === TRASH ? '' : tab.path
    editing = true
    await tick()
    addrInput?.focus()
    addrInput?.select()
  }
  function addrKey(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      editing = false
      goToInput(tab, addrValue)
      ui.focusList[paneIdx]()
    } else if (e.key === 'Escape') {
      editing = false
      ui.focusList[paneIdx]()
    }
  }

  // ---------------------------------------------------------------- filter / search
  let filterEl: HTMLInputElement | undefined = $state()
  let searchMode = $state(false)
  let searchText = $state('')

  async function focusFilter(initial?: string) {
    app.activePane = paneIdx
    if (initial === '\u0000search') {
      searchMode = true
      searchText = tab.searchActive ? tab.searchQuery : tab.filter
    } else if (initial) {
      if (searchMode) searchText += initial
      else tab.filter = tab.filter + initial
    }
    await tick()
    filterEl?.focus()
    if (!initial) filterEl?.select()
  }

  function filterKey(e: KeyboardEvent) {
    const value = (e.target as HTMLInputElement).value
    if (e.key === 'Enter') {
      e.preventDefault()
      if (searchMode || tab.searchActive || e.ctrlKey || value.trim()) {
        startSearch(tab, value)
        searchMode = true
        searchText = value
        tab.filter = ''
      }
      ui.focusList[paneIdx]()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      if (tab.searchActive) stopSearch(tab)
      tab.filter = ''
      searchMode = false
      searchText = ''
      ui.focusList[paneIdx]()
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      ui.focusList[paneIdx]()
      window.dispatchEvent(new KeyboardEvent('keydown', { key: e.key, code: e.code, bubbles: true }))
    }
  }

  function clearSearch() {
    if (tab.searchActive) stopSearch(tab)
    tab.filter = ''
    searchMode = false
    searchText = ''
  }

  // Leaving search when the tab navigates elsewhere
  $effect(() => {
    if (!tab.searchActive && searchMode && !document.activeElement?.isSameNode(filterEl ?? null)) {
      searchMode = false
      searchText = ''
    }
  })

  onMount(() => {
    ui.editAddress[paneIdx] = editAddress
    ui.focusFilter[paneIdx] = focusFilter
  })

  // ---------------------------------------------------------------- tabs drag-reorder
  let dragTab: number | null = null
  function tabDown(e: PointerEvent, i: number) {
    if (e.button === 1) {
      e.preventDefault()
      closeTab(paneIdx, i)
      return
    }
    if (e.button !== 0) return
    selectTab(paneIdx, i)
    dragTab = i
    window.addEventListener(
      'pointerup',
      (ev) => {
        const el = document.elementFromPoint(ev.clientX, ev.clientY)?.closest<HTMLElement>('[data-tab-index]')
        if (el && dragTab != null && el.dataset.pane === String(paneIdx)) {
          const to = Number(el.dataset.tabIndex)
          if (to !== dragTab) moveTab(paneIdx, dragTab, to)
        }
        dragTab = null
      },
      { once: true },
    )
  }

  function tabMenu(e: MouseEvent, i: number) {
    e.preventDefault()
    selectTab(paneIdx, i)
    const n = pane.tabs.length
    const items: MenuItem[] = [
      { label: t('newTab'), icon: 'plus', hint: 'Ctrl+T', run: () => addTab(paneIdx, pane.tabs[i].path) },
      { label: t('duplicateTab'), icon: 'duplicate', run: () => duplicateTab(paneIdx, i) },
      { label: t('reopenTab'), icon: 'refresh', hint: 'Ctrl+Shift+T', run: reopenTab },
      'sep',
      { label: t('closeTab'), icon: 'close', hint: 'Ctrl+W', run: () => closeTab(paneIdx, i) },
      ...(n > 1 ? [
        { label: t('closeOtherTabs'), run: () => closeTabs(paneIdx, (j) => j !== i) },
        ...(i > 0 ? [{ label: t('closeTabsLeft'), run: () => closeTabs(paneIdx, (j) => j < i) }] : []),
        ...(i < n - 1 ? [{ label: t('closeTabsRight'), run: () => closeTabs(paneIdx, (j) => j > i) }] : []),
      ] : []),
      { label: t('closeAllTabs'), hint: 'Ctrl+Shift+W', danger: true, run: () => closeTabs(paneIdx, () => true) },
      'sep',
      { label: t('splitRight'), icon: 'split', hint: 'Ctrl+Shift+S', run: () => { app.activePane = paneIdx; splitPane('row') } },
      { label: t('splitDown'), icon: 'layout', hint: 'Ctrl+S', run: () => { app.activePane = paneIdx; splitPane('col') } },
      ...(settings.paneCount > 1 ? [{ label: t('closePane'), icon: 'close', run: () => closePane(paneIdx) } as MenuItem] : []),
    ]
    app.menu = { x: e.clientX, y: e.clientY, items }
  }

  // ---------------------------------------------------------------- folder view / bookmark buttons
  const special = $derived(tab.path === DRIVES || tab.path === TRASH)
  const scope = $derived(folderScope(tab))
  const dirty = $derived(viewChanged(tab))
  const marked = $derived(bookmarks.some((b) => samePath(b.path, tab.path)))
  const nameOf = (p: string) => basename(p) || p
  const scopeTip = $derived.by(() => {
    const from = inheritedFrom(tab.path)
    if (scope === 'this' || scope === 'sub') return t(scope === 'this' ? 'scopeTipThis' : 'scopeTipSub')
    if (dirty) return t('scopeTipChanged')
    return scope === 'inherited' && from ? t('scopeTipInherited', { name: nameOf(from) }) : t('scopeTipNone')
  })

  function scopeMenu(e: MouseEvent) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    // an ancestor's "with subfolders" view takes over when this folder has none of its own
    const from = inheritedFrom(tab.path)
    const item = (s: 'none' | 'this' | 'sub', label: string): MenuItem => ({
      label, keep: true, run: () => setFolderScope(tab, s),
      checked: () => { const c = folderScope(tab); return (c === 'inherited' ? 'none' : c) === s },
    })
    app.menu = { x: r.left, y: r.bottom, items: [
      item('none', from ? t('scopeInherited', { name: nameOf(from) }) : t('scopeDefault')),
      item('this', t('scopeThis')),
      item('sub', t('scopeSub')),
      'sep',
      { label: t('restoreView'), run: () => restoreView(tab) },
      'sep',
      { label: t('setAsDefault'), run: () => setDefaultView(tab) },
    ] }
  }

  /** ▾ next to back / forward: this tab's history, most recent first, the current entry checked. */
  function historyMenu(e: MouseEvent) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const items = tab.history.map((p, i): MenuItem => ({
      label: p === DRIVES ? t('thisPC') : p === TRASH ? t('recycleBin') : nameOf(p),
      icon: tabGlyph(p),
      hint: p === DRIVES || p === TRASH ? undefined : p,
      checked: i === tab.hIndex,
      run: () => goToHistory(tab, i),
    }))
    app.menu = { x: r.left, y: r.bottom, items: items.reverse() }
  }

  /** ⋮ at the end of the toolbar: existing commands for this folder. */
  function moreMenu(e: MouseEvent) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    app.menu = { x: r.right, y: r.bottom, items: [
      commandItem('refresh', 'refresh'),
      // the folder's path, not the selection (so no Ctrl+Shift+C hint); This PC / Recycle Bin have none
      ...(special ? [] : [{ label: t('copyPath'), icon: 'link', run: () => copyText(tab.path) } as MenuItem]),
      'sep',
      { ...commandItem('newTab', 'tab'), label: t('openNewTab') },
      commandItem('splitRight', 'split'),
    ] }
  }

  const cr = $derived(crumbs(tab.path))

  // ---------------------------------------------------------------- move the pane by its grip
  function gripDown(e: PointerEvent) {
    if (e.button !== 0) return
    e.preventDefault()
    app.activePane = paneIdx
    const [x0, y0] = [e.clientX, e.clientY]
    const move = (ev: PointerEvent) => {
      if (!app.paneDrag && Math.abs(ev.clientX - x0) + Math.abs(ev.clientY - y0) < 6) return
      const el = document.elementFromPoint(ev.clientX, ev.clientY)?.closest<HTMLElement>('.pane')
      const dst = el ? Number(el.dataset.pane) : null
      app.paneDrag = {
        src: paneIdx,
        dst: dst === paneIdx ? null : dst,
        where: el && dst !== paneIdx ? dockAt(el.getBoundingClientRect(), ev.clientX, ev.clientY) : 'center',
      }
    }
    const end = (ev: Event) => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('keydown', esc, true)
      const d = app.paneDrag
      app.paneDrag = null
      if (ev.type === 'pointerup' && d?.dst != null) movePane(d.src, d.dst, d.where)
    }
    const esc = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return
      ev.preventDefault()
      ev.stopPropagation()
      end(ev)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('keydown', esc, true)
  }
  const dropHere = $derived(app.paneDrag?.dst === paneIdx ? app.paneDrag.where : null)

  // ---------------------------------------------------------------- footer counts
  const c = $derived(tab.counts)
  // tree view lists expanded children too, so "shown/all" would not add up there
  const count = (shown: number, all: number) => (shown === all || viewOf(tab) === 'tree' ? `${shown}` : `${shown}/${all}`)
  // With several panes only the active one shows its footer (and any pane still filtering or searching)
  const footShown = $derived(settings.paneCount === 1 || active || !!tab.filter || tab.searchActive)
  // Selected items and their size (folders once their size is known); was in the app's status bar
  const picked = $derived.by(() => {
    let n = 0
    let size = 0
    if (tab.selected.size) for (const e of tab.view) if (tab.selected.has(e.path)) {
      n++
      size += e.isDir ? (tab.dirSizes.get(e.path)?.size ?? 0) : e.size
    }
    return { n, size }
  })
  const zoomPct = $derived(Math.round(zoomOf(tab) * 100))
  const label = $derived(viewLabel(tab))

  // Keep the active tab inside the (possibly narrow) tab strip
  function showActive(node: HTMLElement, i: number) {
    const go = () => {
      const el = node.children[i] as HTMLElement | undefined
      if (!el) return
      const l = el.offsetLeft - node.offsetLeft
      if (l < node.scrollLeft) node.scrollLeft = l
      else if (l + el.offsetWidth > node.scrollLeft + node.clientWidth) node.scrollLeft = l + el.offsetWidth - node.clientWidth
    }
    requestAnimationFrame(go)
    const ro = new ResizeObserver(go)
    ro.observe(node)
    return { update: (n: number) => { i = n; requestAnimationFrame(go) }, destroy: () => ro.disconnect() }
  }

  // Keep the deepest folder visible when the path is longer than the bar
  function scrollEnd(node: HTMLElement, _path: string) {
    const go = () => (node.scrollLeft = node.scrollWidth)
    go()
    const ro = new ResizeObserver(go)
    ro.observe(node)
    return { update: () => requestAnimationFrame(go), destroy: () => ro.disconnect() }
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<section class="pane" data-pane={paneIdx} class:active onpointerdown={() => { if (!active) { app.activePane = paneIdx; updateTitle() } }}>
  <!-- empty space here (and in .strip between tabs) drags the window; double-click maximises (Tauri's drag region) -->
  <div class="tabs" class:corner data-titlebar={top && !app.fullscreen ? '' : undefined}>
    {#if lead}
      <!-- no pane activation: the menu's pane commands act on the pane the user was in -->
      <button class="icon-btn" onpointerdown={(e) => e.stopPropagation()} onclick={mainMenu} title={t('mainMenu')} aria-label={t('mainMenu')}><Glyph name="menu" /></button>
      <button class="icon-btn" onclick={() => runCommand('toggleSidebar')} title={withKey(t('toggleSidebar'), 'toggleSidebar')}><Glyph name="sidebar" /></button>
    {/if}
    <div class="strip" data-titlebar={top && !app.fullscreen ? '' : undefined} use:showActive={pane.active}>
      {#each pane.tabs as tb, i (tb.id)}
        <div
          class="tab"
          class:current={i === pane.active}
          data-tab-index={i}
          data-pane={paneIdx}
          data-drop={tb.path !== DRIVES ? tb.path : undefined}
          onpointerdown={(e) => tabDown(e, i)}
          oncontextmenu={(e) => tabMenu(e, i)}
          title={tb.path === DRIVES ? t('thisPC') : tb.path === TRASH ? t('recycleBin') : tb.path}
        >
          {#if tb.path === DRIVES || tb.path === TRASH}<Glyph name={tabGlyph(tb.path)} />{:else}<Icon kind={isRoot(tb.path) ? 'drive' : 'folder'} size={16} />{/if}
          <span class="ellipsis">{tb.searchActive ? '🔍 ' : ''}{tb.title}</span>
          <button class="x" onpointerdown={(e) => e.stopPropagation()} onclick={() => closeTab(paneIdx, i)} aria-label={t('closeTab')}>
            <Glyph name="close" size={12} />
          </button>
        </div>
      {/each}
    </div>
    <button class="icon-btn" onclick={() => addTab(paneIdx, tab.path)} title={withKey(t('newTab'), 'newTab')}><Glyph name="plus" /></button>
    <button class="icon-btn" onclick={tabList} title={t('tabList')} aria-label={t('tabList')}><Glyph name="down" /></button>
    <div class="drag" data-titlebar={top && !app.fullscreen ? '' : undefined}></div>
  </div>

  <div class="bar">
    <button class="icon-btn" disabled={!tab.canBack} onclick={() => goBack(tab)} title="{t('back')} (Alt+←)"><Glyph name="back" /></button>
    <button class="icon-btn" disabled={!tab.canFwd} onclick={() => goForward(tab)} title="{t('forward')} (Alt+→)"><Glyph name="forward" /></button>
    <button class="icon-btn" disabled={tab.path === DRIVES} onclick={() => goUp(tab)} title="{t('goUp')} (Alt+↑)"><Glyph name="up" /></button>
    <!-- history has one entry exactly when there is neither back nor forward -->
    <button class="icon-btn hist" disabled={!tab.canBack && !tab.canFwd} onclick={historyMenu} title={t('historyMenu')} aria-label={t('historyMenu')}><Glyph name="down" size={14} /></button>
    <span class="vsep"></span>
    {#if !special}
      <button class="icon-btn" class:on={scope === 'this' || scope === 'sub'} class:dirty onclick={scopeMenu} title={withKey(scopeTip, 'folderView')}><Glyph name={dirty ? 'lockDirty' : scope === 'none' ? 'lockOpen' : 'lock'} /></button>
      <button class="icon-btn" class:on={marked} onclick={() => toggleBookmark(tab.path)} title={withKey(t(marked ? 'bookmarkRemove' : 'bookmarkAdd'), 'bookmarkAdd')}><Glyph name="bookmark" /></button>
      <span class="vsep"></span>
    {/if}

    {#if editing}
      <input class="addr" bind:this={addrInput} bind:value={addrValue} onkeydown={addrKey} onblur={() => (editing = false)} spellcheck="false" />
    {:else}
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <div class="addr crumbs" use:scrollEnd={tab.path} onclick={(e) => { if (e.target === e.currentTarget) editAddress() }}>
        {#each cr as c, i (c.path)}
          {#if i > 0}
            {@const up = cr[i - 1].path}
            <button class="sep" onclick={(e) => { const r = e.currentTarget.getBoundingClientRect(); foldersPopup(tab, up, r.left, r.bottom) }} title={t('foldersPopup')}><Glyph name="chevron" size={12} /></button>
          {/if}
          <button class="crumb" data-drop={c.path !== DRIVES ? c.path : undefined} onclick={() => navigate(tab, c.path)}>
            {#if i === 0}<Glyph name="pc" size={14} />&nbsp;{t('thisPC')}{:else if c.path === TRASH}{t('recycleBin')}{:else}{c.label}{/if}
          </button>
        {/each}
        <button class="sep" onclick={(e) => { const r = e.currentTarget.getBoundingClientRect(); foldersPopup(tab, tab.path, r.left, r.bottom) }} title={t('foldersPopup') + ' (Alt+↓)'}><Glyph name="chevron" size={12} /></button>
      </div>
    {/if}
    <button class="icon-btn" onclick={moreMenu} title={t('moreActions')} aria-label={t('moreActions')}><Glyph name="vdots" /></button>
    {#if settings.paneCount > 1}
      <button class="icon-btn grip" onpointerdown={gripDown} title={t('movePane')} aria-label={t('movePane')}><Glyph name="grip" /></button>
      <button class="icon-btn" onclick={() => closePane(paneIdx)} title={t('closePane')} aria-label={t('closePane')}><Glyph name="close" /></button>
    {/if}
  </div>

  {#if tab.searchActive}
    <div class="searchinfo">
      {#if tab.searchRunning}
        <span class="spin"></span> {t('searching', { n: tab.searchResults.length })}
      {:else}
        {t('searchResults', { n: tab.searchResults.length, q: tab.searchQuery })}
        {#if tab.searchTruncated}· {t('searchTruncated', { n: tab.searchResults.length })}{/if}
      {/if}
    </div>
  {/if}

  <FileList {tab} {paneIdx} />

  {#if dropHere}<div class="dock {dropHere}"></div>{/if}

  {#if footShown}
  <div class="foot">
    <div class="filter" class:searching={searchMode || tab.searchActive}>
      <button class="icon-btn mode" class:on={searchMode || tab.searchActive} onclick={() => { searchMode = !searchMode; focusFilter() }} title={t('searchSub') + ' (Ctrl+Shift+F)'}>
        <Glyph name="search" size={14} />
      </button>
      {#if searchMode || tab.searchActive}
        <input bind:this={filterEl} bind:value={searchText} onkeydown={filterKey} placeholder={t('searchPlaceholder')} spellcheck="false" />
      {:else}
        <input bind:this={filterEl} bind:value={tab.filter} onkeydown={filterKey} placeholder={t('filterPlaceholder', { n: c.dirsAll + c.filesAll })} spellcheck="false" />
      {/if}
      {#if tab.filter || tab.searchActive || searchText}
        <button class="clear" onclick={clearSearch} aria-label={t('close')}><span><Glyph name="close" size={24} /></span></button>
      {/if}
      <button class="tune" class:on={tab.hiddenTypes.size > 0} onclick={() => runCommand('typesPopup')} title={withKey(t('typesPopup'), 'typesPopup')} aria-label={t('typesPopup')}>
        <span><Glyph name="tune" size={24} /></span>
      </button>
    </div>
    <span class="info ellipsis">
      {#if picked.n}{t('selected', { n: picked.n })}{picked.size ? ` · ${formatSize(picked.size)}` : ''}{/if}
      {#if tab.space}<span class="dim">{picked.n ? ' · ' : ''}{t('free', { x: formatSize(tab.space.free), y: formatSize(tab.space.total) })}</span>{/if}
    </span>
    <div class="counts">
      <!-- each count shows or hides its kind; at least one kind stays shown -->
      <button class:off={!settings.showFolders} onclick={() => (settings.showFolders = !settings.showFolders || !settings.showFiles)} title={t(settings.showFolders ? 'hideFolders' : 'showFolders')}>
        <Glyph name="folder" size={14} />{count(c.dirs, c.dirsAll)}
      </button>
      <button class:off={!settings.showFiles} onclick={() => (settings.showFiles = !settings.showFiles || !settings.showFolders)} title={t(settings.showFiles ? 'hideFiles' : 'showFiles')}>
        <Glyph name="file" size={14} />{count(c.files, c.filesAll)}
      </button>
    </div>
    {#if tab.path !== DRIVES}
      <button class="view-btn" class:on={!!app.viewPopup && active} onclick={() => { app.activePane = paneIdx; runCommand('viewMenu') }} title={withKey(t('viewMenu'), 'viewMenu')}>
        <Glyph name={label === 'viewList' || label === 'viewTree' || label === 'viewDetails' ? 'list' : 'grid'} size={15} />
        <span>{t(label)}</span><span class="pct">{zoomPct}%</span>
      </button>
    {/if}
  </div>
  {/if}
</section>

<style>
  .pane {
    position: relative;
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg);
    border-top: 2px solid transparent;
  }
  :global(.multi) .pane.active {
    border-top-color: var(--accent);
  }
  .tabs {
    display: flex;
    align-items: center;
    gap: 2px;
    height: calc(var(--top-h) - 2px);
    padding: 6px 6px 0;
    background: var(--panel);
    flex: none;
    overflow: hidden;
  }
  /* room for the fixed window controls (3 × 46px) */
  .tabs.corner {
    padding-right: 138px;
  }
  /* only the tabs scroll; +, ▾ and the drag space stay in view */
  .strip {
    display: flex;
    align-items: center;
    gap: 2px;
    height: 100%;
    /* always room for one tab (the active one, kept in view); the drag space gives way first */
    min-width: 90px;
    overflow-x: auto;
  }
  .strip::-webkit-scrollbar {
    height: 0;
  }
  .drag {
    flex: 1;
    min-width: 8px;
    height: 100%;
  }
  .tab {
    display: flex;
    align-items: center;
    gap: 6px;
    max-width: 220px;
    min-width: 90px;
    height: calc(var(--fs) * 2.4);
    padding: 0 6px 0 10px;
    border-radius: 8px 8px 0 0;
    color: var(--text2);
    flex: 0 1 auto;
  }
  .tab:hover {
    background: var(--hover);
  }
  .tab.current {
    background: var(--bg);
    color: var(--text);
  }
  .tab span {
    flex: 1;
    line-height: 2.2;
  }
  .x {
    width: 18px;
    height: 18px;
    border-radius: 4px;
    display: flex;
    align-items: center;
    justify-content: center;
    opacity: 0;
    color: var(--text2);
  }
  .tab:hover .x,
  .tab.current .x {
    opacity: 1;
  }
  .x:hover {
    background: var(--bg3);
  }
  .bar {
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 6px 8px;
    border-bottom: 1px solid var(--border);
    flex: none;
  }
  .vsep {
    width: 1px;
    height: 20px;
    margin: 0 6px;
    background: var(--border);
    flex: none;
  }
  .hist {
    width: 20px;
  }
  .grip {
    cursor: grab;
  }
  /* where a dragged pane would land: half of this pane, or all of it to swap */
  .dock {
    position: absolute;
    inset: 0;
    z-index: 20;
    pointer-events: none;
    background: color-mix(in srgb, var(--accent) 22%, transparent);
    border: 2px solid var(--accent);
    border-radius: var(--radius);
    transition: inset 0.08s ease-out;
  }
  .dock.left { right: 50%; }
  .dock.right { left: 50%; }
  .dock.top { bottom: 50%; }
  .dock.bottom { top: 50%; }
  .icon-btn.dirty {
    color: var(--accent);
  }
  /* the edit input keeps the global field style; the crumbs are plain text buttons */
  .addr {
    flex: 1;
    min-width: 90px;
    height: calc(var(--fs) * 2.4);
  }
  .crumbs {
    display: flex;
    align-items: center;
    overflow: hidden;
    white-space: nowrap;
    cursor: text;
  }
  .crumb {
    padding: 0 6px;
    border-radius: 4px;
    display: flex;
    align-items: center;
    height: 80%;
    line-height: 2;
    flex: none;
    max-width: 260px;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .crumb:hover {
    background: var(--hover);
  }
  .sep {
    color: var(--text3);
    flex: none;
    height: 80%;
    padding: 0 2px;
    border-radius: 4px;
    display: flex;
    align-items: center;
  }
  .sep:hover {
    background: var(--hover);
    color: var(--text);
  }
  .foot {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 4px 8px;
    border-top: 1px solid var(--border);
    flex: none;
  }
  .filter {
    display: flex;
    align-items: center;
    flex: 0 1 280px;
    min-width: 0;
    background: var(--bg2);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    height: max(36px, calc(var(--fs) * 2.8));
    padding-left: 4px;
  }
  .filter:focus-within {
    border-color: var(--accent);
  }
  .filter.searching {
    border-color: var(--accent);
  }
  .filter input {
    flex: 1;
    min-width: 0;
    border: none;
    background: transparent;
    padding: 0 4px;
  }
  .filter .icon-btn {
    width: 24px;
    height: 24px;
    flex: none;
  }
  /* list-toolbar style: 40px wide, full height, 24px icon in a 32px circle */
  .clear,
  .tune {
    width: 40px;
    height: 100%;
    flex: none;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--text3);
  }
  .clear span,
  .tune span {
    width: 32px;
    height: 32px;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  /* pulled toward the tune toggle so the two hover circles sit 4px apart */
  .clear {
    margin-right: -4px;
  }
  .clear:hover {
    color: var(--danger);
  }
  .clear:hover span {
    background: color-mix(in srgb, var(--danger) 10%, transparent);
  }
  .tune:hover span {
    background: var(--hover);
  }
  .tune.on {
    color: var(--accent);
  }
  .tune.on span {
    background: color-mix(in srgb, var(--accent) 15%, transparent);
  }
  .counts {
    display: flex;
    align-items: center;
    gap: 2px;
    flex: none;
    color: var(--text2);
    font-size: 0.9em;
    white-space: nowrap;
  }
  .counts button {
    display: flex;
    align-items: center;
    gap: 5px;
    height: 28px;
    padding: 0 6px;
    border-radius: var(--radius);
    color: inherit;
  }
  .counts button:hover {
    background: var(--hover);
    color: var(--text);
  }
  /* this kind is hidden */
  .counts button.off {
    color: var(--text3);
    text-decoration: line-through;
  }
  .info {
    flex: 1;
    min-width: 0;
    color: var(--text2);
    font-size: 0.9em;
    line-height: 2;
  }
  .dim {
    color: var(--text3);
  }
  .view-btn {
    flex: none;
    display: flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    padding: 0 8px;
    border-radius: var(--radius);
    color: var(--text2);
    font-size: 0.9em;
  }
  .view-btn:hover,
  .view-btn.on {
    background: var(--hover);
    color: var(--text);
  }
  .pct {
    color: var(--accent);
  }
  .searchinfo {
    padding: 4px 14px;
    font-size: 0.9em;
    color: var(--text2);
    background: var(--bg2);
    border-bottom: 1px solid var(--border);
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .spin {
    width: 10px;
    height: 10px;
    border: 2px solid var(--accent);
    border-right-color: transparent;
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
</style>

<script lang="ts">
  import { onMount } from 'svelte'
  import { formatSize, makeMatcher } from '../format'
  import { t, type Key } from '../i18n.svelte'
  import { DRIVES, TRASH, basename, driveTitle, isWin, samePath } from '../paths'
  import {
    activeTab, addTab, app, bookmarks, navigate, prompt, rankedRecents, removeRecent, settings, sys, toggleBookmark, ui, type MenuItem,
  } from '../store.svelte'
  import { mainMenu, runCommand, withKey } from '../commands'
  import Glyph, { type GlyphName } from './Glyph.svelte'
  import Icon from './Icon.svelte'
  import FolderTree from './FolderTree.svelte'

  const current = $derived(activeTab()?.path ?? '')

  // Filter box: narrows every group; closed groups show open while it has text
  let q = $state('')
  let filterEl: HTMLInputElement | undefined = $state()
  const m = $derived(makeMatcher(q))
  const keep = (label: string) => !m || m(label)
  const open = (id: string) => !!m || !settings.sideClosed.includes(id)
  function toggle(id: string) {
    settings.sideClosed = settings.sideClosed.includes(id) ? settings.sideClosed.filter((x) => x !== id) : [...settings.sideClosed, id]
  }

  const label = (p: string) => basename(p) || p
  const recents = $derived(rankedRecents().slice(0, 10).filter((p) => keep(label(p))))
  // keep each bookmark's index into `bookmarks` for the menu and drag-reorder
  const marks = $derived(bookmarks.map((b, i) => ({ ...b, i })).filter((b) => keep(b.name)))
  const drives = $derived(sys.drives.filter((d) => keep(driveTitle(d))))
  const places = $derived(
    [{ key: 'thisPC', path: DRIVES }, ...sys.places, ...(isWin ? [{ key: 'recycleBin', path: TRASH }] : [])].filter((p) => keep(t(p.key as Key))),
  )

  function filterKey(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault()
      const first = [
        ...(open('recents') ? recents : []),
        ...(open('bookmarks') ? marks.map((b) => b.path) : []),
        ...(open('storage') ? drives.map((d) => d.path) : []),
        ...(open('places') ? places.map((p) => p.path) : []),
      ][0]
      if (first) navigate(activeTab(), first)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      q = ''
      ui.focusList[app.activePane]()
    }
  }

  onMount(() => {
    ui.focusSideFilter = () => {
      filterEl?.focus()
      filterEl?.select()
    }
  })

  function go(path: string, e: MouseEvent) {
    if (e.button === 1 || e.ctrlKey) addTab(app.activePane, path)
    else navigate(activeTab(), path)
  }

  function recentMenu(e: MouseEvent, path: string) {
    e.preventDefault()
    const marked = bookmarks.some((b) => samePath(b.path, path))
    const items: MenuItem[] = [
      { label: t('open'), run: () => navigate(activeTab(), path) },
      { label: t('openNewTab'), run: () => addTab(app.activePane, path) },
      { label: t(marked ? 'bookmarkRemove' : 'bookmarkAdd'), icon: 'star', run: () => toggleBookmark(path) },
      'sep',
      { label: t('recentRemove'), danger: true, run: () => removeRecent(path) },
    ]
    app.menu = { x: e.clientX, y: e.clientY, items }
  }

  function bookmarkMenu(e: MouseEvent, i: number) {
    e.preventDefault()
    const b = bookmarks[i]
    const items: MenuItem[] = [
      { label: t('open'), run: () => navigate(activeTab(), b.path) },
      { label: t('openNewTab'), run: () => addTab(app.activePane, b.path) },
      'sep',
      { label: t('rename'), run: async () => {
        const n = await prompt(t('rename'), b.name, false)
        if (n?.trim()) bookmarks[i].name = n.trim()
      } },
      { label: t('bookmarkRemove'), danger: true, run: () => bookmarks.splice(i, 1) },
    ]
    app.menu = { x: e.clientX, y: e.clientY, items }
  }

  // Drag bookmarks to reorder
  let dragFrom: number | null = null
  function bmDown(e: PointerEvent, i: number) {
    if (e.button !== 0) return
    dragFrom = i
    window.addEventListener(
      'pointerup',
      (ev) => {
        const el = document.elementFromPoint(ev.clientX, ev.clientY)?.closest<HTMLElement>('[data-bm]')
        if (el && dragFrom != null && !app.drag) {
          const to = Number(el.dataset.bm)
          if (to !== dragFrom) {
            const [b] = bookmarks.splice(dragFrom, 1)
            bookmarks.splice(to, 0, b)
          }
        }
        dragFrom = null
      },
      { once: true },
    )
  }

  // Resize
  function resize(e: PointerEvent) {
    const x0 = e.clientX
    const w0 = settings.sidebarWidth
    const mv = (ev: PointerEvent) => (settings.sidebarWidth = Math.max(150, Math.min(420, w0 + ev.clientX - x0)))
    window.addEventListener('pointermove', mv)
    window.addEventListener('pointerup', () => window.removeEventListener('pointermove', mv), { once: true })
  }
</script>

{#snippet head(id: string, text: Key, icon: GlyphName)}
  <button class="group fold" onclick={() => toggle(id)} aria-expanded={open(id)}>
    <Glyph name={icon} size={14} />{t(text)}
    <span class="chev" class:open={open(id)}><Glyph name="chevron" size={11} /></span>
  </button>
{/snippet}

<aside class="side" style="width:{settings.sidebarWidth}px">
  <!-- title bar part over the sidebar: its empty space drags the window -->
  <div class="head" data-tauri-drag-region={app.fullscreen ? undefined : ''}>
    <button class="icon-btn" onclick={mainMenu} title={t('mainMenu')} aria-label={t('mainMenu')}><Glyph name="menu" /></button>
    <button class="icon-btn" onclick={() => runCommand('toggleSidebar')} title={withKey(t('toggleSidebar'), 'toggleSidebar')}><Glyph name="sidebar" /></button>
  </div>
  <div class="filter">
    <span class="ic"><Glyph name="search" size={24} /></span>
    <input bind:this={filterEl} bind:value={q} onkeydown={filterKey} placeholder={t('sideFilter') + '…'} spellcheck="false" />
    {#if q}
      <button class="clear" onclick={() => { q = ''; filterEl?.focus() }} aria-label={t('close')}><span><Glyph name="close" size={24} /></span></button>
    {/if}
  </div>
  <div class="scroll">
    {#if recents.length}
      {@render head('recents', 'recents', 'clock')}
      {#if open('recents')}
        {#each recents as p (p)}
          <button class="item" class:on={samePath(current, p)} data-drop={p} onclick={(e) => go(p, e)} onauxclick={(e) => go(p, e)} oncontextmenu={(e) => recentMenu(e, p)} title={p}>
            <Icon kind="folder" size={16} /> <span class="ellipsis">{label(p)}</span>
          </button>
        {/each}
      {/if}
    {/if}

    {#if !m || marks.length}
      {@render head('bookmarks', 'bookmarks', 'star')}
      {#if open('bookmarks')}
        {#each marks as b (b.path)}
          <button
            class="item"
            class:on={samePath(current, b.path)}
            data-drop={b.path}
            data-bm={b.i}
            onpointerdown={(e) => bmDown(e, b.i)}
            onclick={(e) => go(b.path, e)}
            onauxclick={(e) => go(b.path, e)}
            oncontextmenu={(e) => bookmarkMenu(e, b.i)}
            title={b.path}
          >
            <Glyph name="star" size={14} /> <span class="ellipsis">{b.name}</span>
          </button>
        {:else}
          <div class="hint">{t('noBookmarks')}</div>
        {/each}
      {/if}
    {/if}

    {#if !m || drives.length}
      {@render head('storage', 'storage', 'drive')}
      {#if open('storage')}
        {#each drives as d (d.path)}
          <button class="item drive" class:on={samePath(current, d.path)} data-drop={d.path} onclick={(e) => go(d.path, e)} onauxclick={(e) => go(d.path, e)}>
            <Icon kind="drive" size={16} />
            <span class="dl">
              <span class="ellipsis">{driveTitle(d)}</span>
              {#if d.total}
                <span class="bar"><span style="width:{100 - (d.free / d.total) * 100}%" class:full={d.free / d.total < 0.1}></span></span>
                <span class="free">{t('free', { x: formatSize(d.free), y: formatSize(d.total) })}</span>
              {/if}
            </span>
          </button>
        {/each}
      {/if}
    {/if}

    {#if !m || places.length}
      {@render head('places', 'places', 'pin')}
      {#if open('places')}
        {#each places as p (p.key)}
          <button
            class="item"
            class:on={p.path === DRIVES || p.path === TRASH ? current === p.path : samePath(current, p.path)}
            data-drop={p.path !== DRIVES ? p.path : undefined}
            onclick={(e) => go(p.path, e)}
            onauxclick={(e) => go(p.path, e)}
            title={p.path === DRIVES || p.path === TRASH ? undefined : p.path}
          >
            {#if p.key === 'thisPC'}<Glyph name="pc" />{:else if p.key === 'recycleBin'}<Glyph name="trash" />{:else if p.key === 'home'}<Glyph name="home" />{:else}<Icon kind="folder" size={16} />{/if}
            <span class="ellipsis">{t(p.key as Key)}</span>
          </button>
        {/each}
      {/if}
    {/if}

    {#if !m}
      {@render head('folders', 'folders', 'folder')}
      {#if open('folders')}<FolderTree />{/if}
    {/if}
  </div>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="handle" onpointerdown={resize}></div>
</aside>

<style>
  .side {
    position: relative;
    flex: none;
    background: var(--panel);
    border-right: 1px solid var(--border);
    display: flex;
    flex-direction: column;
  }
  /* same height as the panes' tab row, buttons on the same line as theirs */
  .head {
    flex: none;
    display: flex;
    align-items: center;
    gap: 2px;
    height: var(--top-h);
    padding: 8px 6px 0;
  }
  .filter {
    display: flex;
    align-items: center;
    margin: 4px 6px 0;
    height: max(36px, calc(var(--fs) * 2.8));
    background: var(--bg2);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    flex: none;
  }
  .filter:focus-within {
    border-color: var(--accent);
  }
  .filter input {
    flex: 1;
    min-width: 0;
    height: 100%;
    border: none;
    background: transparent;
    padding: 0 10px 0 6px;
  }
  .filter .ic {
    display: flex;
    padding-left: 8px;
    color: var(--text3);
  }
  /* list-toolbar style: 40px wide, full height, 24px icon in a 32px circle, red on hover */
  .clear {
    width: 40px;
    height: 100%;
    flex: none;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--text3);
  }
  .clear span {
    width: 32px;
    height: 32px;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .clear:hover {
    color: var(--danger);
  }
  .clear:hover span {
    background: color-mix(in srgb, var(--danger) 10%, transparent);
  }
  .scroll {
    overflow-y: auto;
    padding: 0 6px 16px;
    flex: 1;
  }
  .group {
    font-size: 0.8em;
    font-weight: 600;
    color: var(--text3);
    text-transform: uppercase;
    letter-spacing: 0.04em;
    padding: 12px 10px 4px;
  }
  .fold {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 8px;
    text-align: left;
    padding-left: 11px;
  }
  .fold:hover {
    color: var(--text2);
  }
  /* collapse chevron at the right end: right when closed, down when open */
  .chev {
    margin-left: auto;
    display: flex;
    transition: transform 0.12s;
  }
  .chev.open {
    transform: rotate(90deg);
  }
  .item {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 9px;
    padding: 0 10px;
    min-height: calc(var(--fs) * 2.4);
    border-radius: var(--radius);
    text-align: left;
    color: var(--text2);
  }
  .item:hover {
    background: var(--hover);
    color: var(--text);
  }
  .item.on {
    background: var(--sel-inactive);
    color: var(--text);
  }
  .item span.ellipsis {
    line-height: 2.2;
  }
  .drive {
    padding-top: 4px;
    padding-bottom: 6px;
  }
  .dl {
    display: flex;
    flex-direction: column;
    min-width: 0;
    flex: 1;
  }
  .dl .ellipsis {
    line-height: 1.8 !important;
  }
  .bar {
    height: 4px;
    border-radius: 2px;
    background: var(--bg3);
    overflow: hidden;
    margin: 2px 0;
  }
  .bar span {
    display: block;
    height: 100%;
    background: var(--accent);
  }
  .bar span.full {
    background: var(--danger);
  }
  .free {
    font-size: 0.8em;
    color: var(--text3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .hint {
    font-size: 0.85em;
    color: var(--text3);
    padding: 2px 10px 6px;
    line-height: 1.7;
  }
  .handle {
    position: absolute;
    right: -3px;
    top: 0;
    bottom: 0;
    width: 6px;
    cursor: col-resize;
    z-index: 5;
  }
</style>

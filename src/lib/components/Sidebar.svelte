<script lang="ts">
  import { formatSize } from '../format'
  import { t, type Key } from '../i18n.svelte'
  import { DRIVES, TRASH, driveTitle, isWin, samePath } from '../paths'
  import { activeTab, addTab, app, bookmarks, navigate, prompt, settings, sys, type MenuItem } from '../store.svelte'
  import Glyph from './Glyph.svelte'
  import Icon from './Icon.svelte'
  import FolderTree from './FolderTree.svelte'

  const current = $derived(activeTab()?.path ?? '')

  function go(path: string, e: MouseEvent) {
    if (e.button === 1 || e.ctrlKey) addTab(app.activePane, path)
    else navigate(activeTab(), path)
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

<aside class="side" style="width:{settings.sidebarWidth}px">
  <div class="scroll">
    <div class="group">{t('places')}</div>
    <button class="item" class:on={current === DRIVES} onclick={(e) => go(DRIVES, e)} onauxclick={(e) => go(DRIVES, e)}>
      <Glyph name="pc" /> <span class="ellipsis">{t('thisPC')}</span>
    </button>
    {#each sys.places as p (p.key)}
      <button class="item" class:on={samePath(current, p.path)} data-drop={p.path} onclick={(e) => go(p.path, e)} onauxclick={(e) => go(p.path, e)} title={p.path}>
        {#if p.key === 'home'}<Glyph name="home" />{:else}<Icon kind="folder" size={16} />{/if}
        <span class="ellipsis">{t(p.key as Key)}</span>
      </button>
    {/each}

    {#if isWin}
      <button class="item" class:on={current === TRASH} data-drop={TRASH} onclick={(e) => go(TRASH, e)} onauxclick={(e) => go(TRASH, e)}>
        <Glyph name="trash" /> <span class="ellipsis">{t('recycleBin')}</span>
      </button>
    {/if}

    <div class="group">{t('bookmarks')}</div>
    {#each bookmarks as b, i (b.path)}
      <button
        class="item"
        class:on={samePath(current, b.path)}
        data-drop={b.path}
        data-bm={i}
        onpointerdown={(e) => bmDown(e, i)}
        onclick={(e) => go(b.path, e)}
        onauxclick={(e) => go(b.path, e)}
        oncontextmenu={(e) => bookmarkMenu(e, i)}
        title={b.path}
      >
        <Glyph name="star" size={14} /> <span class="ellipsis">{b.name}</span>
      </button>
    {:else}
      <div class="hint">{t('noBookmarks')}</div>
    {/each}

    <button class="group fold" onclick={() => (settings.tree = !settings.tree)} aria-expanded={settings.tree}>
      <span class="chev" class:open={settings.tree}><Glyph name="chevron" size={11} /></span>{t('folders')}
    </button>
    {#if settings.tree}<FolderTree />{/if}

    <div class="group">{t('drives')}</div>
    {#each sys.drives as d (d.path)}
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
  .scroll {
    overflow-y: auto;
    padding: 8px 6px 16px;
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
    gap: 4px;
    text-align: left;
    padding-left: 4px;
  }
  .fold:hover {
    color: var(--text2);
  }
  .chev {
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

<script lang="ts">
  import { onMount } from 'svelte'
  import { getCurrentWebview } from '@tauri-apps/api/webview'
  import { handleKey, runCommand } from './lib/commands'
  import { formatSize } from './lib/format'
  import { t } from './lib/i18n.svelte'
  import { DRIVES } from './lib/paths'
  import {
    activeTab, app, dropOn, goBack, goForward, init, settings, panes, updateTitle, zoomOf, setZoom, viewLabel,
    isLeaf, type Split,
  } from './lib/store.svelte'
  import Pane from './lib/components/Pane.svelte'
  import Sidebar from './lib/components/Sidebar.svelte'
  import PreviewPanel from './lib/components/PreviewPanel.svelte'
  import CommandPalette from './lib/components/CommandPalette.svelte'
  import ContextMenu from './lib/components/ContextMenu.svelte'
  import Dialog from './lib/components/Dialog.svelte'
  import Settings from './lib/components/Settings.svelte'
  import BulkRename from './lib/components/BulkRename.svelte'
  import Overlay from './lib/components/Overlay.svelte'
  import Glyph from './lib/components/Glyph.svelte'
  import ViewPopup from './lib/components/ViewPopup.svelte'

  let ready = $state(false)
  const tab = $derived(ready ? activeTab() : null)

  const status = $derived.by(() => {
    if (!tab) return { items: 0, sel: 0, size: 0 }
    let size = 0
    let sel = 0
    if (tab.selected.size) {
      for (const e of tab.view) if (tab.selected.has(e.path)) {
        sel++
        size += e.isDir ? (tab.dirSizes.get(e.path) ?? 0) : e.size
      }
    }
    return { items: tab.view.length, sel, size }
  })

  // ---------------------------------------------------------------- drag & drop (internal)
  function dropTargetAt(x: number, y: number) {
    const el = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-drop]')
    return el?.dataset.drop ?? null
  }

  function onPointerMove(e: PointerEvent) {
    if (!app.drag) return
    app.drag.x = e.clientX
    app.drag.y = e.clientY
    app.drag.copy = e.ctrlKey
    const target = dropTargetAt(e.clientX, e.clientY)
    app.drag.target = target && !app.drag.paths.includes(target) ? target : null
  }

  function onPointerUp(e: PointerEvent) {
    const d = app.drag
    if (!d) return
    app.drag = null
    if (d.target) dropOn(d.target, d.paths, e.ctrlKey, e.shiftKey)
  }

  // Drag a divider between two panes of a split
  function gutterDown(e: PointerEvent, s: Exclude<Split, { pane: number }>, i: number) {
    e.preventDefault()
    const box = (e.currentTarget as HTMLElement).parentElement!.getBoundingClientRect()
    const total = s.sizes.reduce((a, b) => a + b, 0)
    const span = s.dir === 'row' ? box.width : box.height
    const start = s.dir === 'row' ? e.clientX : e.clientY
    const [a0, b0] = [s.sizes[i], s.sizes[i + 1]]
    const min = total * 0.08
    const mv = (ev: PointerEvent) => {
      const d = (((s.dir === 'row' ? ev.clientX : ev.clientY) - start) / span) * total
      const a = Math.max(min, Math.min(a0 + b0 - min, a0 + d))
      s.sizes[i] = a
      s.sizes[i + 1] = a0 + b0 - a
    }
    window.addEventListener('pointermove', mv)
    window.addEventListener('pointerup', () => window.removeEventListener('pointermove', mv), { once: true })
  }

  onMount(() => {
    init().then(() => {
      ready = true
      updateTitle()
    })

    window.addEventListener('keydown', handleKey)
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    const endFlash = () => (app.flash = null)
    window.addEventListener('pointerdown', endFlash)
    // Mouse back / forward buttons
    const mouse = (e: MouseEvent) => {
      if (e.button === 3) { e.preventDefault(); goBack(activeTab()) }
      if (e.button === 4) { e.preventDefault(); goForward(activeTab()) }
    }
    window.addEventListener('mouseup', mouse)
    // No middle-click autoscroll
    const mid = (e: MouseEvent) => { if (e.button === 1) e.preventDefault() }
    window.addEventListener('mousedown', mid)
    // No browser context menu outside text fields
    const ctx = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('input, textarea, pre')) e.preventDefault()
    }
    window.addEventListener('contextmenu', ctx)

    // Files dropped from Windows Explorer / desktop
    let unlisten: (() => void) | undefined
    getCurrentWebview()
      .onDragDropEvent((ev) => {
        const p = ev.payload
        if (p.type !== 'drop') return
        const ratio = window.devicePixelRatio || 1
        const target = dropTargetAt(p.position.x / ratio, p.position.y / ratio) ?? activeTab().path
        if (target !== DRIVES) dropOn(target, p.paths, true)
      })
      .then((u) => (unlisten = u))
      .catch(() => {})

    return () => {
      window.removeEventListener('keydown', handleKey)
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointerdown', endFlash)
      window.removeEventListener('mouseup', mouse)
      window.removeEventListener('mousedown', mid)
      window.removeEventListener('contextmenu', ctx)
      unlisten?.()
    }
  })
</script>

<div class="app" class:dragging={!!app.drag}>
  <div class="main">
    {#if settings.sidebar}<Sidebar />{/if}
    {#if ready}
      <div class="panes" class:multi={settings.paneCount > 1}>
        {#if settings.split}{@render node(settings.split)}{/if}
      </div>
      {#if settings.preview}<PreviewPanel />{/if}
    {/if}
  </div>

  <footer class="status">
    <span>{t('items', { n: status.items })}</span>
    {#if status.sel}
      <span>· {t('selected', { n: status.sel })}{status.size ? ` · ${formatSize(status.size)}` : ''}</span>
    {/if}
    {#if tab?.space}
      <span class="dim">· {t('free', { x: formatSize(tab.space.free), y: formatSize(tab.space.total) })}</span>
    {/if}
    {#if tab?.remembered}
      <span class="dim" title={t('folderView')}>· {t('folderViewSaved')}</span>
    {/if}
    {#if tab}
      <button class="zoom" onclick={() => setZoom(tab.path, 1)} title={t('zoomReset')}>{t('zoom')} {Math.round(zoomOf(tab.path) * 100)}%</button>
    {/if}
    <span class="hint ellipsis">{t('typeToFilterHint')}</span>
    <div class="toggles">
      <button class="icon-btn" class:on={settings.sidebar} onclick={() => (settings.sidebar = !settings.sidebar)} title="{t('toggleSidebar')} (Ctrl+B)"><Glyph name="sidebar" size={15} /></button>
      <button class="icon-btn" class:on={settings.paneCount > 1} onclick={() => runCommand('toggleDual')} title="{t('toggleDual')} (F3)"><Glyph name="split" size={15} /></button>
      <button class="icon-btn" class:on={settings.preview} onclick={() => (settings.preview = !settings.preview)} title="{t('togglePreview')} (Alt+P)"><Glyph name="preview" size={15} /></button>
      {#if tab}
        {@const label = viewLabel(tab)}
        <button class="view-btn" class:on={app.viewPopup} onclick={() => runCommand('viewMenu')} title={t('viewMenu')}>
          <Glyph name={label === 'viewList' || label === 'viewTree' || label === 'viewDetails' ? 'list' : 'grid'} size={15} />
          {t(label)}
        </button>
      {/if}
      <button class="icon-btn" class:on={settings.showHidden} onclick={() => (settings.showHidden = !settings.showHidden)} title="{t('toggleHidden')} (Ctrl+H)"><Glyph name="eye" size={15} /></button>
      <button class="lang" onclick={() => { settings.lang = settings.lang === 'en' ? 'km' : 'en'; queueMicrotask(updateTitle) }} title={t('switchLang')}>{settings.lang === 'en' ? 'ខ្មែរ' : 'EN'}</button>
      <button class="icon-btn" onclick={() => (app.settingsOpen = true)} title="{t('settings')} (Ctrl+,)"><Glyph name="gear" size={15} /></button>
    </div>
  </footer>
</div>

{#snippet node(s: Split)}
  {#if isLeaf(s)}
    {#if panes[s.pane]?.tabs.length}<Pane paneIdx={s.pane} />{/if}
  {:else}
    <div class="split {s.dir}">
      {#each s.kids as k, i}
        <div class="cell" style="flex:{s.sizes[i]} 1 0">{@render node(k)}</div>
        {#if i < s.kids.length - 1}
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div class="gutter" onpointerdown={(e) => gutterDown(e, s, i)}></div>
        {/if}
      {/each}
    </div>
  {/if}
{/snippet}

{#if app.palette}<CommandPalette />{/if}
{#if app.menu}<ContextMenu />{/if}
{#if app.viewPopup && tab}<ViewPopup />{/if}
{#if app.dialog}<Dialog />{/if}
{#if app.settingsOpen}<Settings />{/if}
{#if app.bulkRename}<BulkRename />{/if}
<Overlay />

<style>
  .app {
    height: 100%;
    display: flex;
    flex-direction: column;
  }
  .app.dragging :global(*) {
    cursor: copy !important;
  }
  .main {
    flex: 1;
    min-height: 0;
    display: flex;
  }
  .panes,
  .split,
  .cell {
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
  }
  .split.col {
    flex-direction: column;
  }
  .gutter {
    flex: none;
    background: var(--border);
    position: relative;
  }
  .row > .gutter {
    width: 1px;
    cursor: col-resize;
  }
  .col > .gutter {
    height: 1px;
    cursor: row-resize;
  }
  /* wider invisible grab area */
  .gutter::after {
    content: '';
    position: absolute;
    inset: -3px;
    z-index: 3;
  }
  .gutter:hover {
    background: var(--accent);
  }
  .status {
    flex: none;
    display: flex;
    align-items: center;
    gap: 6px;
    height: calc(var(--fs) * 2.4);
    padding: 0 6px 0 12px;
    border-top: 1px solid var(--border);
    background: var(--panel);
    color: var(--text2);
    font-size: 0.9em;
    white-space: nowrap;
  }
  .dim,
  .hint {
    color: var(--text3);
  }
  .hint {
    flex: 1;
    text-align: center;
    min-width: 0;
  }
  .toggles {
    display: flex;
    align-items: center;
    gap: 1px;
  }
  .toggles .icon-btn {
    width: 26px;
    height: 24px;
  }
  .zoom {
    padding: 0 6px;
    border-radius: var(--radius);
    color: var(--accent);
  }
  .zoom:hover {
    background: var(--hover);
  }
  .view-btn {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 0 8px;
    height: 24px;
    border-radius: var(--radius);
    color: var(--text2);
  }
  .view-btn:hover,
  .view-btn.on {
    background: var(--hover);
    color: var(--text);
  }
  .lang {
    padding: 0 8px;
    height: 24px;
    border-radius: var(--radius);
    color: var(--text2);
    line-height: 24px;
  }
  .lang:hover {
    background: var(--hover);
    color: var(--text);
  }
</style>

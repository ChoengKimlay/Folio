<script lang="ts">
  import { onMount } from 'svelte'
  import { getCurrentWebview } from '@tauri-apps/api/webview'
  import { handleKey, runCommand } from './lib/commands'
  import { formatSize } from './lib/format'
  import { t } from './lib/i18n.svelte'
  import { DRIVES } from './lib/paths'
  import {
    activeTab, app, dropOn, goBack, goForward, init, settings, panes, updateTitle,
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
      <div class="panes" class:multi={settings.paneCount > 1} data-n={settings.paneCount}>
        {#each panes.slice(0, settings.paneCount) as p, i (p)}
          {#if p.tabs.length}<Pane paneIdx={i} />{/if}
        {/each}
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
    <span class="hint ellipsis">{t('typeToFilterHint')}</span>
    <div class="toggles">
      <button class="icon-btn" class:on={settings.sidebar} onclick={() => (settings.sidebar = !settings.sidebar)} title="{t('toggleSidebar')} (Ctrl+B)"><Glyph name="sidebar" size={15} /></button>
      <button class="icon-btn" class:on={settings.paneCount > 1} onclick={() => runCommand('toggleDual')} title="{t('toggleDual')} (F3)"><Glyph name="split" size={15} /></button>
      <button class="icon-btn" class:on={settings.preview} onclick={() => (settings.preview = !settings.preview)} title="{t('togglePreview')} (Alt+P)"><Glyph name="preview" size={15} /></button>
      <button class="icon-btn" class:on={settings.view === 'details'} onclick={() => (settings.view = 'details')} title="{t('viewDetails')} (Ctrl+1)"><Glyph name="list" size={15} /></button>
      <button class="icon-btn" class:on={settings.view === 'grid'} onclick={() => (settings.view = 'grid')} title="{t('viewGrid')} (Ctrl+2)"><Glyph name="grid" size={15} /></button>
      <button class="icon-btn" class:on={settings.showHidden} onclick={() => (settings.showHidden = !settings.showHidden)} title="{t('toggleHidden')} (Ctrl+H)"><Glyph name="eye" size={15} /></button>
      <button class="lang" onclick={() => { settings.lang = settings.lang === 'en' ? 'km' : 'en'; queueMicrotask(updateTitle) }} title={t('switchLang')}>{settings.lang === 'en' ? 'ខ្មែរ' : 'EN'}</button>
      <button class="icon-btn" onclick={() => (app.settingsOpen = true)} title="{t('settings')} (Ctrl+,)"><Glyph name="gear" size={15} /></button>
    </div>
  </footer>
</div>

{#if app.palette}<CommandPalette />{/if}
{#if app.menu}<ContextMenu />{/if}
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
  .panes {
    flex: 1;
    min-width: 0;
    display: grid;
    grid-template-columns: repeat(var(--cols, 1), minmax(0, 1fr));
    grid-auto-rows: minmax(0, 1fr);
    gap: 1px;
    background: var(--border);
  }
  .panes[data-n='2'] {
    --cols: 2;
  }
  .panes[data-n='3'] {
    --cols: 3;
  }
  .panes[data-n='4'] {
    --cols: 2; /* 2 × 2 */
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

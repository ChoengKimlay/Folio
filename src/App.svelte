<script lang="ts">
  import { onMount } from 'svelte'
  import { getCurrentWebview } from '@tauri-apps/api/webview'
  import { getCurrentWindow } from '@tauri-apps/api/window'
  import { handleKey } from './lib/commands'
  import { api } from './lib/api'
  import { DRIVES, isWin, parent, samePath } from './lib/paths'
  import {
    activeTab, app, dropOn, toast, goBack, goForward, init, settings, panes, updateTitle, isLeaf, type Split,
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
  import ViewPopup from './lib/components/ViewPopup.svelte'
  import WindowControls from './lib/components/WindowControls.svelte'
  import Tooltip from './lib/components/Tooltip.svelte'

  let ready = $state(false)
  const tab = $derived(ready ? activeTab() : null)

  // ---------------------------------------------------------------- drag & drop (internal)
  function dropTargetAt(x: number, y: number) {
    const el = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-drop]')
    return el?.dataset.drop ?? null
  }

  // Paths last dragged out to another app, to recognise them if they're dropped back onto Folio
  let outgoing: string[] = []

  function onPointerMove(e: PointerEvent) {
    if (!app.drag) return
    // Clearly left the window with the button held (a few px of overshoot at the sidebar or tab row doesn't count):
    // hand the drag to Windows, so other apps (Telegram, a browser) can take the files
    const M = 8
    if (isWin && (e.clientX < -M || e.clientY < -M || e.clientX >= innerWidth + M || e.clientY >= innerHeight + M)) {
      const paths = app.drag.paths
      app.drag = null // the webview gets no pointerup once the OS drag owns the mouse
      outgoing = paths
      api.dragOut(paths).catch((err) => toast(String(err), 'error'))
      return
    }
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
    // Title bar (elements marked data-titlebar, clicked directly): double-click maximises / restores; a drag
    // starts only once the pointer moves. Tauri's own drag region starts the OS move loop on the first
    // press of a double-click, which on a maximised window ate the second click and lost the restore rect.
    const win = getCurrentWindow()
    const bar = (e: MouseEvent) => {
      const el = e.target as HTMLElement
      if (e.button !== 0 || !el.hasAttribute?.('data-titlebar')) return
      e.preventDefault()
      if (e.detail === 2) return void win.toggleMaximize().catch(() => {})
      if (e.detail !== 1) return
      const [x0, y0] = [e.screenX, e.screenY]
      const move = (ev: MouseEvent) => {
        if (Math.abs(ev.screenX - x0) + Math.abs(ev.screenY - y0) < 4) return
        stop()
        if (ev.buttons & 1) win.startDragging().catch(() => {})
      }
      const stop = () => {
        window.removeEventListener('mousemove', move)
        window.removeEventListener('mouseup', stop)
      }
      window.addEventListener('mousemove', move)
      window.addEventListener('mouseup', stop)
    }
    window.addEventListener('mousedown', bar)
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
        const hit = dropTargetAt(p.position.x / ratio, p.position.y / ratio)
        // Our own drag-out came back (matched by its paths, not timing): only onto a folder under the pointer,
        // never the active-tab fallback, and as the copy Windows showed; nothing when it's their own folder
        const back = p.paths.length === outgoing.length && p.paths.every((x) => outgoing.some((o) => samePath(o, x)))
        if (back) {
          if (hit && hit !== DRIVES && !p.paths.every((x) => samePath(parent(x) ?? '', hit))) dropOn(hit, p.paths, true)
          return
        }
        const target = hit ?? activeTab().path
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
      window.removeEventListener('mousedown', bar)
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

<WindowControls />
{#if app.palette}<CommandPalette />{/if}
{#if app.menu}<ContextMenu />{/if}
{#if app.viewPopup && tab}<ViewPopup />{/if}
{#if app.dialog}<Dialog />{/if}
{#if app.settingsOpen}<Settings />{/if}
{#if app.bulkRename}<BulkRename />{/if}
<Overlay />
<Tooltip />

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
</style>

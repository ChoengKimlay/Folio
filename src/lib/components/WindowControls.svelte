<script lang="ts">
  // Minimise / maximise / close for the frameless window, pinned to its top-right corner,
  // plus larger corner grab areas than the OS gives a frameless window (a few px)
  import { onMount } from 'svelte'
  import { getCurrentWindow } from '@tauri-apps/api/window'
  import { t } from '../i18n.svelte'
  import { app } from '../store.svelte'
  import Glyph from './Glyph.svelte'

  const w = getCurrentWindow()
  let max = $state(false)

  onMount(() => {
    const sync = () => {
      w.isMaximized().then((m) => (max = m)).catch(() => {})
      w.isFullscreen().then((f) => (app.fullscreen = f)).catch(() => {})
    }
    sync()
    const un = w.onResized(sync)
    return () => { un.then((f) => f()) }
  })

  const CORNERS = [['nw', 'NorthWest'], ['ne', 'NorthEast'], ['sw', 'SouthWest'], ['se', 'SouthEast']] as const
</script>

{#if !app.fullscreen}
  <div class="wc">
    <button onclick={() => w.minimize()} title={t('minimize')} aria-label={t('minimize')}><Glyph name="minimize" size={14} /></button>
    <button onclick={() => w.toggleMaximize()} title={t(max ? 'restoreDown' : 'maximize')} aria-label={t(max ? 'restoreDown' : 'maximize')}>
      <Glyph name={max ? 'restore' : 'maximize'} size={14} />
    </button>
    <button class="close" onclick={() => w.close()} title={t('close')} aria-label={t('close')}><Glyph name="close" size={14} /></button>
  </div>
  {#if !max}
    {#each CORNERS as [c, dir] (c)}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="grip {c}" onpointerdown={(e) => { if (e.button === 0) { e.preventDefault(); w.startResizeDragging(dir).catch(() => {}) } }}></div>
    {/each}
  {/if}
{/if}

<style>
  /* above modal backdrops (z 50), below menus (z 60) */
  .wc {
    position: fixed;
    top: 0;
    right: 0;
    z-index: 55;
    display: flex;
    height: var(--top-h);
    /* covers a corner pane's +/▾ cleanly when the pane is too narrow for both */
    background: var(--panel);
  }
  button {
    width: 46px;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--text2);
  }
  button:hover {
    background: var(--hover);
    color: var(--text);
  }
  /* Windows convention */
  .close:hover {
    background: #c42b1c;
    color: #fff;
  }
  /* over the window controls' corner too: the close button keeps the rest of its 46px */
  .grip {
    position: fixed;
    z-index: 56;
    width: 12px;
    height: 12px;
  }
  .nw { top: 0; left: 0; cursor: nwse-resize; }
  .ne { top: 0; right: 0; cursor: nesw-resize; }
  .sw { bottom: 0; left: 0; cursor: nesw-resize; }
  .se { bottom: 0; right: 0; cursor: nwse-resize; }
</style>

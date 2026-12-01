<script lang="ts">
  // Minimise / maximise / close for the frameless window, pinned to its top-right corner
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
</script>

<div class="wc">
  <button onclick={() => w.minimize()} title={t('minimize')} aria-label={t('minimize')}><Glyph name="minimize" size={14} /></button>
  {#if !app.fullscreen}
    <button onclick={() => w.toggleMaximize()} title={t(max ? 'restoreDown' : 'maximize')} aria-label={t(max ? 'restoreDown' : 'maximize')}>
      <Glyph name={max ? 'restore' : 'maximize'} size={14} />
    </button>
  {/if}
  <button class="close" onclick={() => w.close()} title={t('close')} aria-label={t('close')}><Glyph name="close" size={14} /></button>
</div>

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
</style>

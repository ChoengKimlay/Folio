<script lang="ts">
  import { onMount } from 'svelte'
  import { runCommand, shortcutFor } from '../commands'
  import { t } from '../i18n.svelte'
  import { activeTab, app, setZoom, ui, viewLabel, zoomOf, ZOOM_MAX, ZOOM_MIN } from '../store.svelte'
  import Glyph from './Glyph.svelte'

  // Top to bottom, like FilePilot; each id is both the command and the i18n key
  const ROWS = [
    ['viewXL', 'grid'],
    ['viewLarge', 'grid'],
    ['viewMedium', 'grid'],
    ['viewList', 'list'],
    ['viewTree', 'list'],
    ['viewDetails', 'list'],
  ] as const

  const tab = $derived(activeTab())
  const current = $derived(ROWS.findIndex(([id]) => id === viewLabel(tab)))
  let active = $state(ROWS.findIndex(([id]) => id === viewLabel(activeTab())))
  let pos = $state({ right: 8, bottom: 40 })

  let popup: HTMLDivElement | undefined
  function close() {
    app.viewPopup = false
    // Back to the list, unless focus already went somewhere other than the popup or the button that opened it
    const f = document.activeElement
    if (!f || f === document.body || popup?.contains(f) || f.closest('.status .view-btn')) ui.focusList[app.activePane]()
  }

  function pick(i: number) {
    close()
    runCommand(ROWS[i][0])
  }

  function onKey(e: KeyboardEvent) {
    if (e.ctrlKey || e.altKey || e.metaKey) return
    switch (e.key) {
      case 'ArrowDown':
        active = (active + 1) % ROWS.length
        break
      case 'ArrowUp':
        active = (active - 1 + ROWS.length) % ROWS.length
        break
      case 'Enter':
        pick(active)
        break
      case 'ArrowRight':
      case 'ArrowLeft':
        setZoom(tab.path, zoomOf(tab.path) + (e.key === 'ArrowRight' ? 0.05 : -0.05))
        break
      case 'Escape':
        close()
        break
      default:
        return
    }
    e.preventDefault()
    e.stopPropagation()
  }

  onMount(() => {
    // Anchor above the status bar's view button
    const r = document.querySelector('.status .view-btn')?.getBoundingClientRect()
    if (r) pos = { right: Math.max(4, innerWidth - r.right), bottom: innerHeight - r.top + 4 }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })
</script>

<!-- click, not pointerdown: the click must not land on the view button after the catcher is gone (it would reopen) -->
<!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
<div class="catch" onclick={close} oncontextmenu={(e) => { e.preventDefault(); close() }}></div>
<div class="popup" bind:this={popup} style="right:{pos.right}px; bottom:{pos.bottom}px">
  <div class="rows" role="menu">
    {#each ROWS as [id, glyph], i}
      <button role="menuitemradio" aria-checked={current === i} class:current={current === i} class:active={active === i} onpointerenter={() => (active = i)} onclick={() => pick(i)}>
        <span class="ic"><Glyph name={glyph} size={15} /></span>
        <span class="lb">{t(id)}</span>
        {#if shortcutFor(id)}<kbd>{shortcutFor(id)}</kbd>{/if}
      </button>
    {/each}
  </div>
  <input
    type="range"
    min={ZOOM_MIN}
    max={ZOOM_MAX}
    step="0.05"
    value={zoomOf(tab.path)}
    oninput={(e) => setZoom(tab.path, +e.currentTarget.value)}
    title="{t('zoom')} {Math.round(zoomOf(tab.path) * 100)}%"
    aria-label={t('zoom')}
  />
</div>

<style>
  .catch {
    position: fixed;
    inset: 0;
    z-index: 60;
  }
  .popup {
    position: fixed;
    z-index: 61;
    display: flex;
    gap: 6px;
    padding: 5px;
    background: var(--bg2);
    border: 1px solid var(--border);
    border-radius: 8px;
    box-shadow: var(--shadow);
  }
  .rows {
    min-width: 210px;
  }
  button {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0 10px 0 6px;
    min-height: calc(var(--fs) * 2.3);
    border-radius: 5px;
    text-align: left;
  }
  button.active {
    background: var(--hover);
  }
  button.current {
    background: var(--sel);
  }
  button.active.current {
    box-shadow: inset 0 0 0 1px var(--focus);
  }
  .ic {
    width: 18px;
    display: flex;
    justify-content: center;
    color: var(--text2);
    flex: none;
  }
  .lb {
    flex: 1;
    line-height: 2.1;
    white-space: nowrap;
  }
  kbd {
    margin-left: 14px;
  }
  /* vertical slider, largest at the top */
  input[type='range'] {
    writing-mode: vertical-lr;
    direction: rtl;
    width: 20px;
    margin: 4px 2px;
    accent-color: var(--accent);
  }
</style>

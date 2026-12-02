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
    if (!f || f === document.body || popup?.contains(f) || f.closest('.view-btn')) ui.focusList[app.activePane]()
  }

  // Peek (opened by Ctrl+wheel over a list, like File Pilot): no click catcher, never takes the keyboard,
  // closes 1.2 s after the wheel stops; moving the pointer onto it turns it into the ordinary popup
  const peek = $derived(app.viewPopup === 'peek')
  let timer = 0
  $effect(() => {
    app.zoomTick
    if (!peek) return
    clearTimeout(timer)
    timer = setTimeout(() => { if (app.viewPopup === 'peek') app.viewPopup = false }, 1200)
    return () => clearTimeout(timer)
  })
  const zoomStep = (e: WheelEvent) => {
    e.preventDefault()
    setZoom(tab, zoomOf(tab) + (e.deltaY < 0 ? 0.1 : -0.1))
    tab.scrollToFocus++
  }

  function pick(i: number) {
    close()
    runCommand(ROWS[i][0])
  }

  function onKey(e: KeyboardEvent) {
    // a key while peeking closes it and goes on to its usual use
    if (peek) return void (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key) || (app.viewPopup = false))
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
        setZoom(tab, zoomOf(tab) + (e.key === 'ArrowRight' ? 0.05 : -0.05))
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
    // Anchor above the active pane's view button
    const r = document.querySelector(`.pane[data-pane="${app.activePane}"] .view-btn`)?.getBoundingClientRect()
    if (r) pos = { right: Math.max(4, innerWidth - r.right), bottom: innerHeight - r.top + 4 }
    const away = (e: PointerEvent) => { if (peek && !popup?.contains(e.target as Node)) app.viewPopup = false }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('pointerdown', away, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('pointerdown', away, true)
    }
  })
</script>

<!-- click, not pointerdown: the click must not land on the view button after the catcher is gone (it would reopen) -->
<!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
{#if !peek}<div class="catch" onclick={close} oncontextmenu={(e) => { e.preventDefault(); close() }}></div>{/if}
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="popup" bind:this={popup} style="right:{pos.right}px; bottom:{pos.bottom}px" onwheel={zoomStep} onpointerenter={() => { if (peek) app.viewPopup = true }}>
  <div class="rows" role="menu">
    {#each ROWS as [id, glyph], i}
      <button role="menuitemradio" aria-checked={current === i} class:current={current === i} class:active={active === i} onpointerenter={() => (active = i)} onclick={() => pick(i)}>
        <span class="ic"><Glyph name={glyph} size={15} /></span>
        <span class="lb">{t(id)}</span>
        {#if shortcutFor(id)}<kbd>{shortcutFor(id)}</kbd>{/if}
      </button>
    {/each}
  </div>
  <div class="zoom">
  <span class="pct">{Math.round(zoomOf(tab) * 100)}%</span>
  <input
    type="range"
    min={ZOOM_MIN}
    max={ZOOM_MAX}
    step="0.05"
    value={zoomOf(tab)}
    oninput={(e) => setZoom(tab, +e.currentTarget.value)}
    title="{t('zoom')} {Math.round(zoomOf(tab) * 100)}%"
    aria-label={t('zoom')}
  />
  </div>
</div>

<style>
  .catch {
    position: fixed;
    inset: 0;
    z-index: 60;
  }
  .popup {
    animation: pop-in 0.1s ease-out;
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
  .zoom {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
  }
  .pct {
    min-width: 40px;
    padding-top: 6px;
    text-align: center;
    font-size: 0.85em;
    color: var(--accent);
    font-variant-numeric: tabular-nums;
  }
  /* vertical slider, largest at the top */
  input[type='range'] {
    flex: 1;
    writing-mode: vertical-lr;
    direction: rtl;
    width: 20px;
    margin: 4px 2px;
    accent-color: var(--accent);
  }
</style>

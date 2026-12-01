<script lang="ts">
  import { commands, keysOf, keyString } from '../commands'
  import { fuzzy } from '../format'
  import { t, type Key } from '../i18n.svelte'
  import { options, type Opt } from '../options'
  import { app, settings, THEMES, type Theme } from '../store.svelte'
  import Glyph from './Glyph.svelte'

  type Page = 'options' | 'shortcuts'
  let page: Page = $state('options')
  let recording: string | null = $state(null)
  let query = $state('')

  const THEME_LABEL: Record<Theme, Key> = {
    dark: 'dark', light: 'light', system: 'system', midnight: 'themeMidnight', slate: 'themeSlate', sepia: 'themeSepia',
  }
  // [background, panel, accent] for the theme preview chips
  const THEME_CHIPS: Record<Theme, [string, string, string]> = {
    dark: ['#17181b', '#26282d', '#5b8def'],
    light: ['#ffffff', '#eceef2', '#2f6fe4'],
    system: ['#17181b', '#ffffff', '#5b8def'],
    midnight: ['#000000', '#18181b', '#6a9cff'],
    slate: ['#2e3440', '#3b4252', '#88c0d0'],
    sepia: ['#fbf6ec', '#eadfca', '#b5651d'],
  }
  const ACCENTS = ['#5b8def', '#8b5cf6', '#ec4899', '#e5484d', '#f97316', '#eab308', '#22c55e', '#14b8a6']

  // ---- Options list
  let oq = $state('')
  let active = $state(0)
  let input: HTMLInputElement | undefined = $state()
  let listEl: HTMLDivElement | undefined = $state()
  const shown = $derived.by(() => {
    const q = oq.trim()
    if (!q) return options
    return options
      .map((o) => ({ o, s: fuzzy(q, t(o.label) + ' ' + t(o.desc)) }))
      .filter((r) => r.s >= 0)
      .sort((a, b) => b.s - a.s)
      .map((r) => r.o)
  })

  function setQuery(v: string) {
    oq = v
    active = 0
  }

  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
  const cycle = <T,>(list: T[], cur: T, d: number) => list[(list.indexOf(cur) + d + list.length) % list.length]

  /** Left / Right (and the − + buttons): step a value; theme and accent cycle through their swatches. */
  function adjust(o: Opt, d: number) {
    if (o.kind === 'step') o.set(clamp(o.get() + d, o.min, o.max))
    else if (o.kind === 'slider') o.set(clamp(o.get() + d * o.step, o.min, o.max))
    else if (o.id === 'theme') settings.theme = cycle(THEMES, settings.theme, d)
    else if (o.id === 'accent') settings.accent = cycle(['', ...ACCENTS], settings.accent, d)
  }

  function openChoice(o: Extract<Opt, { kind: 'choice' }>, el: Element | null | undefined) {
    const r = el?.getBoundingClientRect()
    app.menu = {
      x: r?.left ?? innerWidth / 2,
      y: r?.bottom ?? innerHeight / 2,
      items: o.choices().map((c) => ({ label: c.label, checked: o.get() === c.value, run: () => o.set(c.value) })),
    }
  }

  /** Enter on a row: flip a toggle, open a choice menu. */
  function activate(o: Opt) {
    if (o.kind === 'toggle') o.set(!o.get())
    else if (o.kind === 'choice') openChoice(o, listEl?.querySelector(`[data-i="${active}"] .choice`))
  }

  function move(d: number) {
    if (!shown.length) return
    active = clamp(active + d, 0, shown.length - 1)
    listEl?.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }

  /** Keys for the options list; true when handled. */
  function optionKey(e: KeyboardEvent) {
    const target = e.target as HTMLElement
    const o = shown[active]
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp':
        move(e.key === 'ArrowDown' ? 1 : -1)
        return true
      case 'Enter':
        // a focused button (tab, Close, chip, switch) clicks itself
        if (!o || target.closest('button')) return false
        activate(o)
        return true
      case 'ArrowLeft':
      case 'ArrowRight':
        // a focused slider moves itself; with a query typed the caret moves in the search box
        if (!o || o.kind === 'toggle' || o.kind === 'choice' || (target as HTMLInputElement).type === 'range') return false
        if (target === input && oq) return false
        adjust(o, e.key === 'ArrowRight' ? 1 : -1)
        return true
    }
    return false
  }

  // focus the search box whenever the Options page appears (input is re-created on each switch)
  $effect(() => input?.focus())

  const list = $derived(
    commands
      .filter((c) => c.label)
      .filter((c) => !query.trim() || t(c.label!).toLowerCase().includes(query.trim().toLowerCase())),
  )

  /** Give `ks` to command `id`, taking it away from any other command that had it. */
  function assign(id: string, ks: string) {
    for (const c of commands) if (c.id !== id && keysOf(c).includes(ks)) settings.keys[c.id] = keysOf(c).filter((k) => k !== ks)
    settings.keys[id] = [ks]
  }

  function key(e: KeyboardEvent) {
    if (app.menu) return // the choice menu handles its own keys
    e.stopPropagation()
    if (recording) {
      e.preventDefault()
      if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return
      if (e.key !== 'Escape') assign(recording, keyString(e))
      recording = null
      return
    }
    if (e.key === 'Escape') app.settingsOpen = false
    else if (page === 'options' && optionKey(e)) e.preventDefault()
  }
</script>

<!-- keys go to the window so recording works wherever focus is -->
<svelte:window onkeydown={key} />

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="backdrop" onclick={(e) => { if (e.target === e.currentTarget) app.settingsOpen = false }}>
  <div class="modal">
    <h3>{t('settings')}</h3>
    <div class="tabs" role="tablist">
      {#each [['options', 'options'], ['shortcuts', 'shortcuts']] as [id, label] (id)}
        <button role="tab" aria-selected={page === id} class:on={page === id} onclick={() => (page = id as Page)}>{t(label as Key)}</button>
      {/each}
    </div>

    <div class="body">
      {#if page === 'options'}
        <div class="find">
          <span class="ic"><Glyph name="search" size={15} /></span>
          <input bind:this={input} value={oq} oninput={(e) => setQuery(e.currentTarget.value)} placeholder={t('searchOptions') + '…'} aria-label={t('searchOptions')} spellcheck="false" />
          {#if oq}
            <button class="clear" onclick={() => { setQuery(''); input?.focus() }} aria-label={t('clear')}><span><Glyph name="close" size={24} /></span></button>
          {/if}
        </div>
        <div class="opts" bind:this={listEl}>
          {#each shown as o, i (o.id)}
            <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
            <div class="opt" class:active={active === i} class:custom={o.kind === 'custom'} class:indent={o.indent} data-i={i} onpointerdown={() => (active = i)} onfocusin={() => (active = i)}>
              <div class="txt">
                <div class="lb">{t(o.label)}</div>
                <div class="desc">{t(o.desc)}</div>
              </div>
              {#if o.kind === 'toggle'}
                <button class="switch" class:on={o.get()} role="switch" aria-checked={o.get()} aria-label={t(o.label)} onclick={() => o.set(!o.get())}></button>
              {:else if o.kind === 'choice'}
                <button class="btn choice" onclick={(e) => openChoice(o, e.currentTarget)}>
                  {o.choices().find((c) => c.value === o.get())?.label ?? o.get()}
                  <span class="caret"><Glyph name="chevron" size={12} /></span>
                </button>
              {:else if o.kind === 'step'}
                <div class="stepper">
                  <button class="btn" onclick={() => adjust(o, -1)} disabled={o.get() <= o.min}>−</button>
                  <span class="val">{o.get()}</span>
                  <button class="btn" onclick={() => adjust(o, 1)} disabled={o.get() >= o.max}>+</button>
                </div>
              {:else if o.kind === 'slider'}
                <div class="slider">
                  <input type="range" min={o.min} max={o.max} step={o.step} value={o.get()} oninput={(e) => o.set(+e.currentTarget.value)} aria-label={t(o.label)} />
                  <span class="val">+{o.get()}</span>
                </div>
              {:else if o.id === 'theme'}
                <div class="themes">
                  {#each THEMES as th (th)}
                    {@const c = THEME_CHIPS[th]}
                    <button class="theme" class:on={settings.theme === th} onclick={() => (settings.theme = th)}>
                      <span class="chip" style="background:linear-gradient(135deg, {c[0]} 50%, {c[1]} 50%)"><i style="background:{c[2]}"></i></span>
                      {t(THEME_LABEL[th])}
                    </button>
                  {/each}
                </div>
              {:else if o.id === 'accent'}
                <div class="accents">
                  <button class="sw def" class:on={!settings.accent} onclick={() => (settings.accent = '')} title={t('accentDefault')}>A</button>
                  {#each ACCENTS as a (a)}
                    <button class="sw" class:on={settings.accent === a} style="background:{a}" onclick={() => (settings.accent = a)} aria-label={a}></button>
                  {/each}
                  <input type="color" value={settings.accent || '#5b8def'} oninput={(e) => (settings.accent = e.currentTarget.value)} title={t('accent')} />
                </div>
              {/if}
            </div>
          {:else}
            <div class="none">{t('noMatch')}</div>
          {/each}
        </div>
      {:else}
        <div class="keys-top">
          <input placeholder={t('command')} bind:value={query} spellcheck="false" />
          <button class="btn" onclick={() => (settings.keys = {})}>{t('resetAll')}</button>
        </div>
        <div class="keys">
          {#each list as c (c.id)}
            {@const ks = keysOf(c)}
            <div class="krow">
              <span class="kname">{t(c.label!)}</span>
              <span class="kkeys">
                {#if recording === c.id}
                  <kbd class="rec">{t('pressKeys')}</kbd>
                {:else}
                  {#each ks as k (k)}<kbd class="key">{k}</kbd>{/each}
                {/if}
              </span>
              <button class="btn sm" onclick={() => (recording = c.id)}>{t('change')}</button>
              {#if ks.length}<button class="btn sm" onclick={() => (settings.keys[c.id] = [])}>{t('removeKey')}</button>{/if}
              {#if settings.keys[c.id]}<button class="btn sm" onclick={() => delete settings.keys[c.id]}>{t('resetKey')}</button>{/if}
            </div>
          {/each}
        </div>
      {/if}
    </div>
    <div class="actions">
      {#if page === 'options'}
        <span class="hints">
          <kbd>↑↓</kbd> {t('keyMove')} <kbd>Enter</kbd> {t('keyChange')} <kbd>←→</kbd> {t('keyAdjust')} <kbd>Esc</kbd> {t('close')}
        </span>
      {/if}
      <button class="btn primary" onclick={() => (app.settingsOpen = false)}>{t('close')}</button>
    </div>
  </div>
</div>

<style>
  .modal {
    width: min(640px, 92vw);
  }
  .tabs {
    display: flex;
    gap: 2px;
    padding: 4px 12px 0;
    border-bottom: 1px solid var(--border);
  }
  .tabs button {
    padding: 4px 12px;
    line-height: 2;
    color: var(--text2);
    border-bottom: 2px solid transparent;
  }
  .tabs button.on {
    color: var(--text);
    border-bottom-color: var(--accent);
  }
  .body {
    min-height: 330px;
    padding-top: 14px !important;
  }
  /* search box: list-toolbar style ✕ (as in ContextMenu.svelte) */
  .find {
    display: flex;
    align-items: center;
    gap: 8px;
    height: max(36px, calc(var(--fs) * 2.8));
    padding-left: 10px;
    margin-bottom: 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--bg);
  }
  .find:focus-within {
    border-color: var(--accent);
  }
  .find .ic {
    display: flex;
    color: var(--text2);
  }
  .find input {
    flex: 1;
    min-width: 0;
    height: 100%;
    padding: 0;
    border: none;
    background: transparent;
  }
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
  .opts {
    max-height: 46vh;
    overflow-y: auto;
    padding: 2px;
  }
  .opt {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px 16px;
    padding: 6px 10px;
    border-radius: var(--radius);
  }
  .opt.indent {
    padding-left: 28px;
  }
  .opt.active {
    box-shadow: inset 0 0 0 2px var(--focus);
  }
  .txt {
    flex: 1;
    min-width: 0;
  }
  .lb {
    line-height: 1.9;
  }
  .desc {
    color: var(--text2);
    font-size: 0.92em;
    line-height: 1.8;
  }
  /* theme chips and accent swatches go on their own line under the text */
  .opt.custom .txt {
    flex-basis: 100%;
  }
  .none {
    padding: 12px 10px;
    color: var(--text2);
  }
  .switch {
    position: relative;
    width: 36px;
    height: 20px;
    flex: none;
    border-radius: 10px;
    background: var(--bg3);
    border: 1px solid var(--border);
  }
  .switch::after {
    content: '';
    position: absolute;
    top: 2px;
    left: 2px;
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: var(--text2);
    transition: transform 0.12s;
  }
  .switch.on {
    background: var(--accent);
    border-color: var(--accent);
  }
  .switch.on::after {
    transform: translateX(16px);
    background: #fff;
  }
  .choice {
    display: flex;
    align-items: center;
    gap: 8px;
    line-height: 1.9;
  }
  .caret {
    display: flex;
    color: var(--text2);
    transform: rotate(90deg);
  }
  .stepper,
  .slider {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .stepper .btn {
    width: 30px;
    padding: 2px 0;
  }
  .stepper .btn:disabled {
    opacity: 0.4;
  }
  .val {
    min-width: 2.2em;
    text-align: center;
  }
  input[type='range'] {
    width: 140px;
    accent-color: var(--accent);
  }
  .actions .hints {
    flex: 1;
    align-self: center;
    color: var(--text2);
    font-size: 0.9em;
  }
  .hints kbd {
    margin-left: 6px;
  }
  .hints kbd:first-child {
    margin-left: 0;
  }
  .themes {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 6px;
  }
  .theme {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 4px 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    line-height: 2;
    text-align: left;
  }
  .theme:hover {
    background: var(--hover);
  }
  .theme.on {
    border-color: var(--accent);
    box-shadow: inset 0 0 0 1px var(--accent);
  }
  .chip {
    position: relative;
    width: 22px;
    height: 22px;
    flex: none;
    border-radius: 50%;
    border: 1px solid var(--border);
  }
  .chip i {
    position: absolute;
    right: -2px;
    bottom: -2px;
    width: 9px;
    height: 9px;
    border-radius: 50%;
    border: 1.5px solid var(--bg2);
  }
  .accents {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .sw {
    width: 24px;
    height: 24px;
    border-radius: 50%;
    border: 2px solid transparent;
    outline: 1px solid var(--border);
  }
  .sw.on {
    border-color: var(--bg2);
    outline: 2px solid var(--text);
  }
  .sw.def {
    background: var(--bg3);
    color: var(--text2);
    font-size: 0.8em;
    font-weight: 700;
  }
  input[type='color'] {
    width: 32px;
    height: 26px;
    padding: 1px 2px;
  }
  .keys-top {
    display: flex;
    gap: 8px;
    margin-bottom: 8px;
  }
  .keys-top input {
    flex: 1;
  }
  .keys {
    max-height: 46vh;
    overflow-y: auto;
  }
  .krow {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 2px 4px;
    border-radius: var(--radius);
  }
  .krow:hover {
    background: var(--hover);
  }
  .kname {
    flex: 1;
    min-width: 0;
    line-height: 2.2;
  }
  .kkeys {
    display: flex;
    gap: 4px;
  }
  .key,
  .rec {
    padding: 1px 6px;
    border: 1px solid var(--border);
    border-radius: 4px;
    background: var(--bg3);
    color: var(--text2);
    white-space: nowrap;
  }
  .rec {
    border-color: var(--accent);
    color: var(--accent);
  }
  .btn.sm {
    padding: 1px 8px;
    font-size: 0.9em;
  }
</style>

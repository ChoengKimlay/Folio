<script lang="ts">
  import { commands, DIR_ORDER_LABEL, GROUP_LABEL, keysOf, keyString } from '../commands'
  import { t, type Key } from '../i18n.svelte'
  import { app, FONT_MAX, FONT_MIN, MAX_PANES, setPaneCount, settings, THEMES, updateTitle, type Theme } from '../store.svelte'

  type Page = 'general' | 'appearance' | 'shortcuts'
  let page: Page = $state('general')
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
    e.stopPropagation()
    if (recording) {
      e.preventDefault()
      if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return
      if (e.key !== 'Escape') assign(recording, keyString(e))
      recording = null
      return
    }
    if (e.key === 'Escape') app.settingsOpen = false
  }
</script>

<!-- keys go to the window so recording works wherever focus is -->
<svelte:window onkeydown={key} />

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="backdrop" onclick={(e) => { if (e.target === e.currentTarget) app.settingsOpen = false }}>
  <div class="modal">
    <h3>{t('settings')}</h3>
    <div class="tabs" role="tablist">
      {#each [['general', 'general'], ['appearance', 'appearance'], ['shortcuts', 'shortcuts']] as [id, label] (id)}
        <button role="tab" aria-selected={page === id} class:on={page === id} onclick={() => (page = id as Page)}>{t(label as Key)}</button>
      {/each}
    </div>

    <div class="body">
      {#if page === 'general'}
        <div class="grid">
          <label for="s-lang">{t('language')}</label>
          <select id="s-lang" bind:value={settings.lang} onchange={() => queueMicrotask(updateTitle)}>
            <option value="km">ខ្មែរ (Khmer)</option>
            <option value="en">English</option>
          </select>

          <label for="s-layout">{t('layout')}</label>
          <select id="s-layout" value={settings.paneCount} onchange={(e) => setPaneCount(Number(e.currentTarget.value))}>
            {#each Array.from({ length: MAX_PANES }, (_, i) => i + 1) as n (n)}
              <option value={n}>{t(('layout' + n) as Key)}</option>
            {/each}
          </select>

          <label for="s-dirs">{t('dirOrder')}</label>
          <select id="s-dirs" bind:value={settings.dirOrder}>
            {#each Object.entries(DIR_ORDER_LABEL) as [v, label] (v)}
              <option value={v}>{t(label)}</option>
            {/each}
          </select>

          <label for="s-group">{t('groupBy')}</label>
          <select id="s-group" bind:value={settings.groupBy}>
            {#each Object.entries(GROUP_LABEL) as [g, label] (g)}
              <option value={g}>{t(label)}</option>
            {/each}
          </select>

          <span></span>
          <div class="checks">
            <label><input type="checkbox" bind:checked={settings.showHidden} /> {t('showHidden')}</label>
            <label><input type="checkbox" bind:checked={settings.askTrash} /> {t('askTrash')}</label>
            <label><input type="checkbox" bind:checked={settings.autoSizes} /> {t('autoSizes')}</label>
            <label><input type="checkbox" bind:checked={settings.vimKeys} /> {t('vimKeys')}</label>
          </div>
        </div>
      {:else if page === 'appearance'}
        <div class="grid">
          <span>{t('theme')}</span>
          <div class="themes">
            {#each THEMES as th (th)}
              {@const c = THEME_CHIPS[th]}
              <button class="theme" class:on={settings.theme === th} onclick={() => (settings.theme = th)}>
                <span class="chip" style="background:linear-gradient(135deg, {c[0]} 50%, {c[1]} 50%)"><i style="background:{c[2]}"></i></span>
                {t(THEME_LABEL[th])}
              </button>
            {/each}
          </div>

          <span>{t('accent')}</span>
          <div class="accents">
            <button class="sw def" class:on={!settings.accent} onclick={() => (settings.accent = '')} title={t('accentDefault')}>A</button>
            {#each ACCENTS as a (a)}
              <button class="sw" class:on={settings.accent === a} style="background:{a}" onclick={() => (settings.accent = a)} aria-label={a}></button>
            {/each}
            <input type="color" value={settings.accent || '#5b8def'} oninput={(e) => (settings.accent = e.currentTarget.value)} title={t('accent')} />
          </div>

          <label for="s-fs">{t('textSize')}</label>
          <div class="row">
            <input id="s-fs" type="range" min={FONT_MIN} max={FONT_MAX} step="1" bind:value={settings.fontSize} />
            <span>{settings.fontSize}px</span>
          </div>

          <label for="s-sp">{t('rowSpacing')}</label>
          <div class="row">
            <input id="s-sp" type="range" min="0" max="4" step="1" bind:value={settings.rowSpacing} />
            <span>+{settings.rowSpacing}</span>
          </div>

          <span></span>
          <div class="checks">
            <label><input type="checkbox" bind:checked={settings.nativeIcons} /> {t('nativeIcons')}</label>
            <label><input type="checkbox" bind:checked={settings.showExt} /> {t('showExt')}</label>
            <label><input type="checkbox" bind:checked={settings.altRows} /> {t('altRows')}</label>
            <label><input type="checkbox" bind:checked={settings.dimInactive} /> {t('dimInactive')}</label>
            <label><input type="checkbox" bind:checked={settings.checkboxes} /> {t('showCheckboxes')}</label>
          </div>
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
  .grid {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 14px 18px;
    align-items: center;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .row input {
    flex: 1;
  }
  .checks {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .checks label {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  input[type='checkbox'],
  input[type='range'] {
    accent-color: var(--accent);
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

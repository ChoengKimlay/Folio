<script lang="ts">
  import { t } from '../i18n.svelte'
  import { app, settings, updateTitle } from '../store.svelte'

  function key(e: KeyboardEvent) {
    e.stopPropagation()
    if (e.key === 'Escape') app.settingsOpen = false
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<div class="backdrop" onkeydown={key} onclick={(e) => { if (e.target === e.currentTarget) app.settingsOpen = false }}>
  <div class="modal">
    <h3>{t('settings')}</h3>
    <div class="body grid">
      <label for="s-lang">{t('language')}</label>
      <select id="s-lang" bind:value={settings.lang} onchange={() => queueMicrotask(updateTitle)}>
        <option value="km">ខ្មែរ (Khmer)</option>
        <option value="en">English</option>
      </select>

      <label for="s-theme">{t('theme')}</label>
      <select id="s-theme" bind:value={settings.theme}>
        <option value="dark">{t('dark')}</option>
        <option value="light">{t('light')}</option>
        <option value="system">{t('system')}</option>
      </select>

      <label for="s-fs">{t('textSize')}</label>
      <div class="row">
        <input id="s-fs" type="range" min="11" max="18" step="1" bind:value={settings.fontSize} />
        <span>{settings.fontSize}px</span>
      </div>

      <span></span>
      <div class="checks">
        <label><input type="checkbox" bind:checked={settings.showHidden} /> {t('showHidden')}</label>
        <label><input type="checkbox" bind:checked={settings.foldersFirst} /> {t('foldersFirst')}</label>
        <label><input type="checkbox" bind:checked={settings.askTrash} /> {t('askTrash')}</label>
        <label><input type="checkbox" bind:checked={settings.autoSizes} /> {t('autoSizes')}</label>
      </div>
    </div>
    <div class="actions">
      <button class="btn primary" onclick={() => (app.settingsOpen = false)}>{t('close')}</button>
    </div>
  </div>
</div>

<style>
  .grid {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 12px 18px;
    align-items: center;
    min-width: 440px;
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
</style>

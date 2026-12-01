<script lang="ts">
  import { onMount, tick } from 'svelte'
  import { api, type DirSize } from '../api'
  import { formatDate, formatSize, kindOf } from '../format'
  import { t } from '../i18n.svelte'
  import { app, settings, type DialogState } from '../store.svelte'
  import Icon from './Icon.svelte'

  const d: DialogState = app.dialog!
  let value = $state(d.kind === 'prompt' ? d.value : '')
  let input: HTMLInputElement | undefined = $state()
  let firstBtn: HTMLButtonElement | undefined = $state()
  let size = $state<DirSize | null>(null)

  function close(result: unknown) {
    app.dialog = null
    ;(d.resolve as (v: unknown) => void)(result)
  }

  onMount(async () => {
    await tick()
    if (input) {
      input.focus()
      const dot = value.lastIndexOf('.')
      if (d.kind === 'prompt' && d.selectBase && dot > 0) input.setSelectionRange(0, dot)
      else input.select()
    } else firstBtn?.focus()
    if (d.kind === 'props' && d.entry.isDir) size = await api.folderSize(d.entry.path).catch(() => null)
  })

  function key(e: KeyboardEvent) {
    e.stopPropagation()
    if (e.key === 'Escape') close(d.kind === 'confirm' ? false : null)
    else if (e.key === 'Enter' && d.kind === 'prompt') close(value)
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<div class="backdrop" onkeydown={key} onclick={(e) => { if (e.target === e.currentTarget) close(d.kind === 'confirm' ? false : null) }}>
  <div class="modal" role="dialog">
    {#if d.kind === 'prompt'}
      <h3>{d.title}</h3>
      <div class="body"><input bind:this={input} bind:value spellcheck="false" style="width:100%" /></div>
      <div class="actions">
        <button class="btn" onclick={() => close(null)}>{t('cancel')}</button>
        <button class="btn primary" onclick={() => close(value)}>{t('ok')}</button>
      </div>
    {:else if d.kind === 'confirm'}
      <h3>{d.title}</h3>
      <div class="actions">
        <button class="btn" onclick={() => close(false)}>{t('cancel')}</button>
        <button bind:this={firstBtn} class="btn {d.danger ? 'danger' : 'primary'}" onclick={() => close(true)}>{t('ok')}</button>
      </div>
    {:else if d.kind === 'conflict'}
      <h3>{d.title}</h3>
      <div class="body names">
        {#each d.names.slice(0, 12) as n}<div class="ellipsis">{n}</div>{/each}
        {#if d.names.length > 12}<div>… +{d.names.length - 12}</div>{/if}
      </div>
      <div class="actions">
        <button class="btn" onclick={() => close(null)}>{t('cancel')}</button>
        <button class="btn" onclick={() => close('skip')}>{t('skip')}</button>
        <button class="btn" onclick={() => close('overwrite')}>{t('replace')}</button>
        <button bind:this={firstBtn} class="btn primary" onclick={() => close('rename')}>{t('keepBoth')}</button>
      </div>
    {:else if d.kind === 'props'}
      {@const e = d.entry}
      <div class="props-head">
        <Icon kind={kindOf(e)} size={40} />
        <div class="pname">{e.name}</div>
      </div>
      <div class="body">
        <dl>
          <dt>{t('type')}</dt><dd>{e.isDir ? t('fileFolder') : e.ext ? t('fileOf', { ext: e.ext.toUpperCase() }) : '—'}</dd>
          <dt>{t('path')}</dt><dd class="sel">{e.path}</dd>
          <dt>{t('size')}</dt>
          <dd>
            {#if e.isDir}
              {#if size}{formatSize(size.size)} ({size.size.toLocaleString()} B){:else}{t('calculating')}{/if}
            {:else}
              {formatSize(e.size)} ({e.size.toLocaleString()} B)
            {/if}
          </dd>
          {#if e.isDir && size}<dt>{t('contains')}</dt><dd>{t('filesFolders', { f: size.files, d: size.dirs })}</dd>{/if}
          <dt>{t('created')}</dt><dd>{formatDate(e.created, settings.lang)}</dd>
          <dt>{t('modified')}</dt><dd>{formatDate(e.modified, settings.lang)}</dd>
          <dt>{t('attributes')}</dt>
          <dd>{[e.readonly && t('readonlyAttr'), e.hidden && t('hiddenAttr'), e.isLink && t('linkAttr')].filter(Boolean).join(', ') || '—'}</dd>
        </dl>
      </div>
      <div class="actions">
        <button bind:this={firstBtn} class="btn primary" onclick={() => close(null)}>{t('close')}</button>
      </div>
    {/if}
  </div>
</div>

<style>
  .names {
    max-height: 240px;
    color: var(--text2);
    line-height: 1.9;
  }
  .props-head {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 16px 16px 4px;
  }
  .pname {
    font-weight: 600;
    font-size: 1.1em;
    line-height: 1.8;
    word-break: break-word;
    user-select: text;
  }
  dl {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 6px 16px;
    margin: 0;
  }
  dt {
    color: var(--text3);
  }
  dd {
    margin: 0;
    word-break: break-all;
  }
  .sel {
    user-select: text;
  }
</style>

<script lang="ts">
  import { api, fileSrc, type DirSize, type Entry } from '../api'
  import { AUDIO_PREVIEW, formatDate, formatSize, IMAGE_PREVIEW, kindOf, TEXT_PREVIEW, VIDEO_PREVIEW } from '../format'
  import { t } from '../i18n.svelte'
  import { DRIVES } from '../paths'
  import { activeTab, settings } from '../store.svelte'
  import Icon from './Icon.svelte'

  const tab = $derived(activeTab())
  const entry: Entry | null = $derived.by(() => {
    const tb = tab
    if (!tb || tb.path === DRIVES || !tb.focus) return null
    return tb.view.find((e) => e.path === tb.focus) ?? null
  })

  let text = $state<string | null>(null)
  let truncated = $state(false)
  let binary = $state(false)
  let folderInfo = $state<DirSize | null>(null)
  let folderCount = $state<number | null>(null)
  let calculating = $state(false)
  let timer = 0

  $effect(() => {
    const e = entry
    text = null
    binary = false
    folderInfo = null
    folderCount = null
    calculating = false
    clearTimeout(timer)
    if (!e) return
    timer = window.setTimeout(async () => {
      if (e.isDir) {
        const list = await api.listDir(e.path).catch(() => null)
        if (entry === e) folderCount = list?.length ?? null
      } else if (TEXT_PREVIEW.has(e.ext) || (!e.ext && e.size < 512 * 1024) || kindOf(e) === 'file') {
        const p = await api.readPreview(e.path, 200 * 1024).catch(() => null)
        if (entry !== e || !p) return
        binary = p.binary
        text = p.binary ? null : p.text
        truncated = p.truncated
      }
    }, 120)
  })

  async function computeSize() {
    const e = entry
    if (!e) return
    calculating = true
    const r = await api.folderSize(e.path).catch(() => null)
    if (entry === e) {
      folderInfo = r
      calculating = false
    }
  }

  function resize(ev: PointerEvent) {
    const x0 = ev.clientX
    const w0 = settings.previewWidth
    const mv = (e: PointerEvent) => (settings.previewWidth = Math.max(220, Math.min(900, w0 - (e.clientX - x0))))
    window.addEventListener('pointermove', mv)
    window.addEventListener('pointerup', () => window.removeEventListener('pointermove', mv), { once: true })
  }
</script>

<aside class="preview" style="width:{settings.previewWidth}px">
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="handle" onpointerdown={resize}></div>
  {#if !entry}
    <div class="none">{t('noSelection')}</div>
  {:else}
    {@const kind = kindOf(entry)}
    <div class="media">
      {#if IMAGE_PREVIEW.has(entry.ext)}
        <img src={fileSrc(entry.path)} alt={entry.name} />
      {:else if VIDEO_PREVIEW.has(entry.ext)}
        <!-- svelte-ignore a11y_media_has_caption -->
        <video src={fileSrc(entry.path)} controls></video>
      {:else if AUDIO_PREVIEW.has(entry.ext)}
        <div class="big"><Icon kind="audio" size={72} /></div>
        <audio src={fileSrc(entry.path)} controls></audio>
      {:else if entry.ext === 'pdf'}
        <iframe src={fileSrc(entry.path)} title={entry.name}></iframe>
      {:else if text !== null}
        <pre>{text}</pre>
        {#if truncated}<div class="note">{t('truncated')}</div>{/if}
      {:else}
        <div class="big"><Icon {kind} size={84} /></div>
        {#if binary}<div class="note">{t('noPreview')}</div>{/if}
      {/if}
    </div>

    <div class="info">
      <div class="name">{entry.name}</div>
      <dl>
        {#if entry.isDir}
          {#if folderCount !== null}
            <dt>{t('contains')}</dt><dd>{t('items', { n: folderCount })}</dd>
          {/if}
          <dt>{t('size')}</dt>
          <dd>
            {#if folderInfo}
              {formatSize(folderInfo.size)} · {t('filesFolders', { f: folderInfo.files, d: folderInfo.dirs })}
            {:else if calculating}
              {t('calculating')}
            {:else if tab.dirSizes.get(entry.path) != null}
              {formatSize(tab.dirSizes.get(entry.path)!)}
            {:else}
              <button class="link" onclick={computeSize}>{t('computeSize')}</button>
            {/if}
          </dd>
        {:else}
          <dt>{t('size')}</dt><dd>{formatSize(entry.size)} <span class="dim">({entry.size.toLocaleString()} B)</span></dd>
        {/if}
        <dt>{t('modified')}</dt><dd>{formatDate(entry.modified, settings.lang)}</dd>
        <dt>{t('created')}</dt><dd>{formatDate(entry.created, settings.lang)}</dd>
        <dt>{t('path')}</dt><dd class="path">{entry.path}</dd>
      </dl>
    </div>
  {/if}
</aside>

<style>
  .preview {
    position: relative;
    flex: none;
    border-left: 1px solid var(--border);
    background: var(--panel);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  .handle {
    position: absolute;
    left: -3px;
    top: 0;
    bottom: 0;
    width: 6px;
    cursor: col-resize;
    z-index: 5;
  }
  .none {
    margin: auto;
    color: var(--text3);
    padding: 20px;
    text-align: center;
  }
  .media {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 12px;
    gap: 10px;
    overflow: hidden;
  }
  .media img,
  .media video {
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
    border-radius: 6px;
  }
  .media iframe {
    width: 100%;
    height: 100%;
    border: none;
    border-radius: 6px;
    background: #fff;
  }
  .media audio {
    width: 100%;
  }
  pre {
    align-self: stretch;
    flex: 1;
    margin: 0;
    overflow: auto;
    font-family: var(--mono);
    font-size: 0.88em;
    line-height: 1.75;
    white-space: pre-wrap;
    word-break: break-word;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 10px;
    user-select: text;
  }
  .note {
    color: var(--text3);
    font-size: 0.85em;
  }
  .info {
    border-top: 1px solid var(--border);
    padding: 12px 14px 16px;
    flex: none;
    max-height: 45%;
    overflow: auto;
  }
  .name {
    font-weight: 600;
    font-size: 1.05em;
    line-height: 1.8;
    word-break: break-word;
    margin-bottom: 6px;
    user-select: text;
  }
  dl {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 3px 12px;
    margin: 0;
    font-size: 0.92em;
  }
  dt {
    color: var(--text3);
    white-space: nowrap;
  }
  dd {
    margin: 0;
    min-width: 0;
  }
  .path {
    word-break: break-all;
    user-select: text;
    color: var(--text2);
  }
  .dim {
    color: var(--text3);
  }
  .link {
    color: var(--accent);
  }
  .link:hover {
    text-decoration: underline;
  }
</style>

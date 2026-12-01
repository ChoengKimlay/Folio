<script lang="ts">
  import { api, fileSrc, type DirSize, type Entry } from '../api'
  import { AUDIO_PREVIEW, formatDate, formatSize, IMAGE_PREVIEW, kindOf, norm, TEXT_PREVIEW, VIDEO_PREVIEW } from '../format'
  import { t } from '../i18n.svelte'
  import { DRIVES } from '../paths'
  import { activeTab, app, settings } from '../store.svelte'
  import Icon from './Icon.svelte'
  import Glyph from './Glyph.svelte'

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

  // Text tools (FilePilot's inspector): filter lines, line numbers, wrap, text size
  let pfilter = $state('')
  let imgActual = $state(false)
  const MAX_LINES = 5000
  const lines = $derived(text === null ? [] : text.split(/\r?\n/))
  const numbered = $derived.by(() => {
    const q = norm(pfilter.trim())
    const all = lines.map((l, i) => [i + 1, l] as const)
    return (q ? all.filter(([, l]) => norm(l).includes(q)) : all).slice(0, MAX_LINES)
  })
  const fontStep = (d: number) => (settings.previewFont = Math.round(Math.min(2, Math.max(0.7, settings.previewFont + d)) * 10) / 10)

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
  <!-- title bar strip under the window controls: this panel owns the window's top-right corner -->
  <div class="ptop" data-tauri-drag-region={app.fullscreen ? undefined : ''}></div>
  {#if !entry}
    <div class="none">{t('noSelection')}</div>
  {:else}
    {@const kind = kindOf(entry)}
    <div class="media">
      {#if IMAGE_PREVIEW.has(entry.ext)}
        <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
        <img src={fileSrc(entry.path)} alt={entry.name} class:actual={imgActual} onclick={() => (imgActual = !imgActual)} title={t('imageScale')} />
      {:else if VIDEO_PREVIEW.has(entry.ext)}
        <!-- svelte-ignore a11y_media_has_caption -->
        <video src={fileSrc(entry.path)} controls></video>
      {:else if AUDIO_PREVIEW.has(entry.ext)}
        <div class="big"><Icon kind="audio" size={72} /></div>
        <audio src={fileSrc(entry.path)} controls></audio>
      {:else if entry.ext === 'pdf'}
        <iframe src={fileSrc(entry.path)} title={entry.name}></iframe>
      {:else if text !== null}
        <div class="ptools">
          <input class="pfind" placeholder={t('filterPreview')} bind:value={pfilter} spellcheck="false" />
          <button class="icon-btn" class:on={settings.previewLines} onclick={() => (settings.previewLines = !settings.previewLines)} title={t('lineNumbers')}><Glyph name="list" size={14} /></button>
          <button class="icon-btn" class:on={settings.previewWrap} onclick={() => (settings.previewWrap = !settings.previewWrap)} title={t('wordWrap')}><Glyph name="text" size={14} /></button>
          <button class="icon-btn small" onclick={() => fontStep(-0.1)} title={t('previewSmaller')}>A−</button>
          <button class="icon-btn" onclick={() => fontStep(0.1)} title={t('previewLarger')}>A+</button>
        </div>
        {#if settings.previewLines || pfilter.trim()}
          <div class="code" class:nowrap={!settings.previewWrap} style="font-size:{0.88 * settings.previewFont}em">
            {#each numbered as [n, l] (n)}
              <div class="ln">{#if settings.previewLines}<span class="no">{n}</span>{/if}<span class="tx">{l}</span></div>
            {/each}
          </div>
        {:else}
          <pre class:nowrap={!settings.previewWrap} style="font-size:{0.88 * settings.previewFont}em">{text}</pre>
        {/if}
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
              {formatSize(tab.dirSizes.get(entry.path)!.size)}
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
  .ptop {
    flex: none;
    height: var(--top-h);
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
  .media img.actual {
    max-width: none;
    max-height: none;
    align-self: flex-start;
  }
  .media:has(img.actual) {
    overflow: auto;
    justify-content: flex-start;
  }
  .media img {
    cursor: zoom-in;
  }
  .media img.actual {
    cursor: zoom-out;
  }
  .ptools {
    align-self: stretch;
    display: flex;
    align-items: center;
    gap: 2px;
  }
  .pfind {
    flex: 1;
    min-width: 0;
    height: 26px;
    padding: 0 8px;
    font-size: 0.9em;
  }
  .ptools .icon-btn {
    width: 26px;
    height: 26px;
    font-size: 0.82em;
    font-weight: 600;
  }
  .code {
    align-self: stretch;
    flex: 1;
    overflow: auto;
    font-family: var(--mono);
    line-height: 1.75;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 10px 10px 10px 0;
    user-select: text;
  }
  .ln {
    display: flex;
    gap: 10px;
  }
  .no {
    flex: none;
    min-width: 3.5ch;
    text-align: right;
    color: var(--text3);
    user-select: none;
  }
  .tx {
    white-space: pre-wrap;
    word-break: break-word;
    min-width: 0;
    padding-left: 10px;
  }
  .ln:has(.no) .tx {
    padding-left: 0;
  }
  .nowrap .tx,
  pre.nowrap {
    white-space: pre;
    word-break: normal;
  }
  pre {
    align-self: stretch;
    flex: 1;
    margin: 0;
    overflow: auto;
    font-family: var(--mono);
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

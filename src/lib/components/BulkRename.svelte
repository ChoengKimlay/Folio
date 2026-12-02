<script lang="ts">
  import { onMount, tick } from 'svelte'
  import { api } from '../api'
  import { t } from '../i18n.svelte'
  import { basename, join, parent } from '../paths'
  import { activeTab, app, recordOp, refresh, toast } from '../store.svelte'

  const paths = app.bulkRename!
  // dates for {date} / {mdate} / {cdate}, as YYYY-MM-DD (sorts well and is valid in file names)
  const meta = new Map(activeTab().view.map((e) => [e.path, e]))
  const ymd = (ms: number) => {
    if (!ms) return ''
    const d = new Date(ms)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  }
  const today = ymd(Date.now())
  let find = $state('')
  let replace = $state('')
  let regex = $state(false)
  let template = $state('{name}')
  let startAt = $state(1)
  let letterCase = $state<'keep' | 'lower' | 'upper'>('keep')
  let first: HTMLInputElement

  function split(name: string) {
    const dot = name.lastIndexOf('.')
    return dot > 0 ? { stem: name.slice(0, dot), ext: name.slice(dot + 1) } : { stem: name, ext: '' }
  }

  const rows = $derived.by(() => {
    let re: RegExp | null = null
    let reErr = false
    if (find) {
      try {
        re = regex ? new RegExp(find, 'gu') : new RegExp(find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gu')
      } catch {
        reErr = true
      }
    }
    const seen = new Map<string, number>()
    const out = paths.map((p, i) => {
      const orig = basename(p)
      const { stem, ext } = split(orig)
      let s = re ? stem.replace(re, replace) : stem
      let name = template
        .replaceAll('{name}', s)
        .replace(/\{n(?::(\d+))?\}/g, (_, w) => String(startAt + i).padStart(Number(w ?? 0), '0'))
        .replaceAll('{ext}', ext)
        .replaceAll('{date}', today)
        .replaceAll('{mdate}', ymd(meta.get(p)?.modified ?? 0))
        .replaceAll('{cdate}', ymd(meta.get(p)?.created ?? 0))
      if (!template.includes('{ext}') && ext) name += '.' + ext
      if (letterCase === 'lower') name = name.toLowerCase()
      else if (letterCase === 'upper') name = name.toUpperCase()
      name = name.normalize('NFC')
      const k = name.toLowerCase()
      seen.set(k, (seen.get(k) ?? 0) + 1)
      return { path: p, orig, name }
    })
    return { rows: out, reErr, dupes: new Set([...seen].filter(([, n]) => n > 1).map(([k]) => k)) }
  })

  const changed = $derived(rows.rows.filter((r) => r.name !== r.orig && r.name.trim()))
  const valid = $derived(!rows.reErr && rows.dupes.size === 0 && changed.length > 0)

  async function apply() {
    if (!valid) return
    try {
      const r = await api.bulkRename(changed.map((r) => ({ path: r.path, name: r.name })))
      if (r.errors.length) toast(r.errors.slice(0, 3).join('\n'), 'error')
      // the paths each item really got, "(2)" names included
      if (r.done.length) recordOp({ kind: 'rename', pairs: r.done })
    } catch (e) {
      toast(String(e), 'error')
    }
    app.bulkRename = null
    const tab = activeTab()
    refresh(tab)
    const dir = parent(paths[0])
    if (dir) tab.selected = new Set(changed.map((r) => join(dir, r.name)))
  }

  function key(e: KeyboardEvent) {
    e.stopPropagation()
    if (e.key === 'Escape') app.bulkRename = null
    if (e.key === 'Enter' && e.ctrlKey) apply()
  }

  onMount(async () => {
    await tick()
    first.focus()
  })
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<div class="backdrop" onkeydown={key} onclick={(e) => { if (e.target === e.currentTarget) app.bulkRename = null }}>
  <div class="modal wide">
    <h3>{t('bulkRename')} · {paths.length}</h3>
    <div class="body">
      <div class="form">
        <label for="br-find">{t('find')}</label>
        <input id="br-find" bind:this={first} bind:value={find} class:bad={rows.reErr} spellcheck="false" />
        <label for="br-rep">{t('replaceWith')}</label>
        <input id="br-rep" bind:value={replace} spellcheck="false" />
        <span></span>
        <label class="chk"><input type="checkbox" bind:checked={regex} /> {t('useRegex')}</label>
        <label for="br-tpl">{t('template')}</label>
        <div>
          <input id="br-tpl" bind:value={template} spellcheck="false" style="width:100%" />
          <div class="help">{t('templateHelp')}</div>
        </div>
        <label for="br-start">{t('startAt')}</label>
        <div class="inline">
          <input id="br-start" type="number" bind:value={startAt} style="width:90px" />
          <span class="lbl">{t('letterCase')}</span>
          <select bind:value={letterCase}>
            <option value="keep">{t('caseKeep')}</option>
            <option value="lower">{t('caseLower')}</option>
            <option value="upper">{t('caseUpper')}</option>
          </select>
        </div>
      </div>
      <div class="table">
        <div class="th">{t('original')}</div>
        <div class="th">{t('newName')}</div>
        {#each rows.rows.slice(0, 300) as r (r.path)}
          <div class="ellipsis dim">{r.orig}</div>
          <div class="ellipsis" class:chg={r.name !== r.orig} class:bad={rows.dupes.has(r.name.toLowerCase())}>{r.name}</div>
        {/each}
      </div>
    </div>
    <div class="actions">
      <button class="btn" onclick={() => (app.bulkRename = null)}>{t('cancel')}</button>
      <button class="btn primary" disabled={!valid} onclick={apply}>{t('applyRename', { n: changed.length })}</button>
    </div>
  </div>
</div>

<style>
  .wide {
    width: 760px;
  }
  .form {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 8px 14px;
    align-items: center;
    margin-bottom: 12px;
  }
  .chk {
    display: flex;
    gap: 6px;
    align-items: center;
  }
  .inline {
    display: flex;
    gap: 10px;
    align-items: center;
  }
  .lbl {
    color: var(--text2);
  }
  .help {
    font-size: 0.82em;
    color: var(--text3);
    margin-top: 2px;
  }
  .table {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 0 16px;
    border-top: 1px solid var(--border);
    padding-top: 6px;
    max-height: 300px;
    overflow: auto;
    line-height: 2;
  }
  .th {
    font-weight: 600;
    color: var(--text2);
    position: sticky;
    top: 0;
    background: var(--bg2);
  }
  .dim {
    color: var(--text2);
  }
  .chg {
    color: var(--accent);
  }
  .bad {
    color: var(--danger) !important;
    border-color: var(--danger) !important;
  }
  button:disabled {
    opacity: 0.5;
  }
</style>

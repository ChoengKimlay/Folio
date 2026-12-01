<script lang="ts">
  import { onMount, tick } from 'svelte'
  import { commands, keysOf } from '../commands'
  import { fuzzy } from '../format'
  import { t, type Key } from '../i18n.svelte'
  import { DRIVES, driveTitle } from '../paths'
  import { activeTab, app, bookmarks, goToInput, navigate, panes, rankedRecents, selectTab, settings, sys } from '../store.svelte'

  type Item = { group: string; label: string; sub?: string; hint?: string; run: () => void; id?: string }

  let input: HTMLInputElement
  let q = $state(app.paletteText)
  let idx = $state(0)

  const recents = $derived(rankedRecents())
  const all: Item[] = $derived.by(() => {
    const items: Item[] = []
    for (const c of commands) {
      if (!c.label) continue
      items.push({ group: settings.pinned.includes(c.id) ? '★' : '⌘', label: t(c.label), hint: keysOf(c)[0], run: c.run, id: c.id })
    }
    // Open tabs, like FilePilot's tab search
    panes.slice(0, settings.paneCount).forEach((p, pi) =>
      p.tabs.forEach((tb, ti) => items.push({ group: '⧉', label: tb.title, sub: tb.path === DRIVES ? undefined : tb.path, run: () => selectTab(pi, ti) })),
    )
    for (const b of bookmarks) items.push({ group: '★', label: b.name, sub: b.path, run: () => navigate(activeTab(), b.path) })
    for (const p of sys.places) items.push({ group: '⌂', label: t(p.key as Key), sub: p.path, run: () => navigate(activeTab(), p.path) })
    for (const d of sys.drives) items.push({ group: '⛁', label: driveTitle(d), sub: d.path, run: () => navigate(activeTab(), d.path) })
    for (const r of recents) items.push({ group: '↺', label: r.split(/[\\/]/).filter(Boolean).pop() ?? r, sub: r, run: () => navigate(activeTab(), r) })
    items.push({ group: '⌂', label: t('thisPC'), run: () => navigate(activeTab(), DRIVES) })
    return items
  })

  // English command names stay searchable when the UI is in Khmer
  const englishOf = new Map(commands.filter((c) => c.label).map((c) => [c.run, c.id]))

  const results = $derived.by(() => {
    const query = q.trim()
    const looksLikePath = /^([A-Za-z]:|\\\\|\/|~|%)/.test(query)
    let list: (Item & { s: number })[]
    if (!query) list = all.filter((i) => i.group !== '↺' || recents.indexOf(i.sub!) < 8).map((i) => ({ ...i, s: 0 }))
    else
      list = all
        .map((i) => {
          const s = Math.max(fuzzy(query, i.label), i.sub ? fuzzy(query, i.sub) - 50 : -1, fuzzy(query, englishOf.get(i.run) ?? '') - 20)
          return { ...i, s }
        })
        .filter((i) => i.s >= 0)
        .sort((a, b) => b.s - a.s)
    const head: (Item & { s: number })[] = looksLikePath
      ? [{ group: '→', label: `${t('goTo')} ${query}`, run: () => goToInput(activeTab(), query), s: 1e9 }]
      : []
    return head.concat(list).slice(0, 60)
  })

  $effect(() => {
    q
    idx = 0
  })

  onMount(async () => {
    await tick()
    input.focus()
  })

  /** Star / unstar a command for Quick commands (Ctrl+Shift+Q) */
  function pin(id: string) {
    const i = settings.pinned.indexOf(id)
    if (i >= 0) settings.pinned.splice(i, 1)
    else settings.pinned.push(id)
  }

  function run(i: Item) {
    app.palette = false
    i.run()
  }

  function key(e: KeyboardEvent) {
    if (e.key === 'ArrowDown') {
      idx = Math.min(results.length - 1, idx + 1)
      e.preventDefault()
    } else if (e.key === 'ArrowUp') {
      idx = Math.max(0, idx - 1)
      e.preventDefault()
    } else if (e.key === 'Enter') {
      if (results[idx]) run(results[idx])
      e.preventDefault()
    } else if (e.key === 'Escape') {
      app.palette = false
      e.preventDefault()
    } else if (e.ctrlKey && e.code === 'KeyD' && results[idx]?.id) {
      pin(results[idx].id!)
      e.preventDefault()
    }
    e.stopPropagation()
  }

  $effect(() => {
    document.querySelector(`.pal [data-i="${idx}"]`)?.scrollIntoView({ block: 'nearest' })
  })
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="backdrop" onclick={(e) => { if (e.target === e.currentTarget) app.palette = false }}>
  <div class="modal pal">
    <input bind:this={input} bind:value={q} onkeydown={key} placeholder={t('commandPalette') + '…'} spellcheck="false" />
    <div class="list">
      {#each results as r, i}
        <button class="it" class:on={i === idx} data-i={i} onclick={() => run(r)} onmousemove={() => (idx = i)}>
          <span class="g">{r.group}</span>
          <span class="l ellipsis">{r.label}</span>
          {#if r.sub}<span class="s ellipsis">{r.sub}</span>{/if}
          {#if r.hint}<kbd>{r.hint}</kbd>{/if}
          {#if r.id}
            <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
            <span class="pin" class:pinned={settings.pinned.includes(r.id)} onclick={(e) => { e.stopPropagation(); pin(r.id!) }} title={t('pinCommand')}>★</span>
          {/if}
        </button>
      {/each}
    </div>
  </div>
</div>

<style>
  .pal {
    width: 620px;
  }
  input {
    margin: 10px;
    padding: 8px 12px;
    font-size: 1.1em;
  }
  .list {
    overflow-y: auto;
    padding: 0 6px 8px;
  }
  .it {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0 10px;
    min-height: calc(var(--fs) * 2.5);
    border-radius: 6px;
    text-align: left;
  }
  .it.on {
    background: var(--sel);
  }
  .pin {
    color: var(--text3);
    opacity: 0;
    padding: 0 2px;
  }
  .it:hover .pin,
  .it.on .pin {
    opacity: 1;
  }
  .pin.pinned {
    color: var(--accent);
    opacity: 1;
  }
  .g {
    width: 16px;
    text-align: center;
    color: var(--text3);
    flex: none;
  }
  .l {
    flex: none;
    max-width: 55%;
    line-height: 2.3;
  }
  .s {
    flex: 1;
    color: var(--text3);
    font-size: 0.88em;
  }
  kbd {
    margin-left: auto;
    flex: none;
  }
</style>

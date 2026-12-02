<script lang="ts">
  import { onMount, tick, untrack } from 'svelte'
  import { fuzzy } from '../format'
  import { t } from '../i18n.svelte'
  import { app, ui, type MenuItem } from '../store.svelte'
  import Glyph from './Glyph.svelte'

  type Item = Exclude<MenuItem, 'sep'>
  /** `max`: height cap (px) once late items arrive, so the menu doesn't move */
  type Level = { id: number; items: MenuItem[]; x: number; y: number; active: number; max?: number }

  const menu = app.menu!
  // `root` is the live (proxied) list: items appended after opening (Windows shell items) show up
  const { x: ox, y: oy, items: root, search, placeholder, up } = menu
  let nextId = 0
  let levels: Level[] = $state([{ id: nextId++, items: root, x: ox, y: oy, active: -1 }])
  const els: HTMLDivElement[] = []
  let q = $state('')
  let input: HTMLInputElement | undefined = $state()

  function close() {
    app.menu = null
    // The search input held focus: give it back to the list, unless an item already moved it elsewhere
    const f = document.activeElement
    if (search && (!f || f === document.body || els[0]?.contains(f))) ui.focusList[app.activePane]()
  }

  /** Every runnable item, submenus included, labelled with its path ("View › Details"). */
  const flatten = (items: MenuItem[], path = ''): Item[] =>
    items.flatMap((it) => (it === 'sep' || it.disabled ? [] : it.items ? flatten(it.items, path + it.label + ' › ') : [{ ...it, label: path + it.label }]))
  const all = $derived(search ? flatten(root) : [])
  const ranked = (v: string) =>
    v ? all.map((it) => ({ it, s: fuzzy(v, it.label) })).filter((r) => r.s >= 0).sort((a, b) => b.s - a.s).map((r) => r.it) : root

  /** A query swaps the root list for the ranked flat list; level 0 keeps its id so the input keeps focus. */
  async function setQuery(v: string) {
    q = v
    const items = ranked(v)
    levels = [Object.assign(levels[0], { items, active: v && items.length ? 0 : -1, x: ox, y: oy, max: undefined })]
    await tick()
    if (els[0]) fit(els[0], 0)
  }

  // Items appended after opening: re-rank an active search keeping the highlighted item, and stay on screen
  // Tracks every slot, not just the length: the loading row is replaced in place
  let primed = false
  $effect(() => {
    root.slice()
    if (!primed) return void (primed = true)
    untrack(async () => {
      const L = levels[0]
      if (q) {
        const cur = L.items[L.active]
        const label = cur && cur !== 'sep' ? cur.label : null
        L.items = ranked(q)
        // nothing highlighted (no match yet) stays so: Enter must not run an item the user never saw
        L.active = label === null ? -1 : L.items.findIndex((it) => it !== 'sep' && it.label === label)
      }
      await tick()
      if (!els[0] || up) return
      // Don't move rows under the pointer: the menu keeps its top and the new rows scroll
      L.max = innerHeight - L.y - 4
      const w = els[0].getBoundingClientRect().width
      if (L.x + w > innerWidth - 4) L.x = Math.max(4, innerWidth - w - 4)
    })
  })

  /** Highlight item i of level li and open its submenu, if it has one. */
  function activate(li: number, i: number, el?: HTMLElement | null) {
    levels = levels.slice(0, li + 1)
    levels[li].active = i
    const it = levels[li].items[i]
    if (it === 'sep' || !it.items) return
    const r = (el ?? els[li]?.querySelector(`[data-i="${i}"]`))?.getBoundingClientRect()
    if (r) levels.push({ id: nextId++, items: it.items, x: r.right - 2, y: r.top - 5, active: -1 })
  }

  function choose(it: Item) {
    if (it.items) return
    if (!it.keep) close()
    it.run?.()
  }
  const isChecked = (it: Item) => (typeof it.checked === 'function' ? it.checked() : it.checked)

  /** Keep a menu inside the window; submenus flip to the left of their parent. */
  function fit(node: HTMLElement, li: number) {
    const r = node.getBoundingClientRect()
    const L = levels[li]
    let { x, y } = L
    if (up && !li) y = Math.max(4, y - r.height)
    if (x + r.width > innerWidth - 4) x = li ? Math.max(4, levels[li - 1].x - r.width + 4) : Math.max(4, x - r.width)
    if (y + r.height > innerHeight - 4) y = Math.max(4, innerHeight - r.height - 4)
    L.x = x
    L.y = y
  }

  const selectable = (it: MenuItem) => it !== 'sep' && !it.disabled
  // Arrow keys scroll rows under a resting pointer: hover waits for a real move before taking the highlight
  let keyNav = false

  function onKey(e: KeyboardEvent) {
    const li = levels.length - 1
    const L = levels[li]
    const step = (d: number) => {
      const n = L.items.length
      let i = L.active
      for (let k = 0; k < n; k++) {
        i = (i + d + n) % n
        if (selectable(L.items[i])) return i
      }
      return -1
    }
    if (q && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) return // caret moves in the search input
    switch (e.key) {
      case 'Escape':
        if (q) setQuery('')
        else if (li) levels = levels.slice(0, li)
        else close()
        break
      case 'ArrowDown':
      case 'ArrowUp':
        keyNav = true
        L.active = step(e.key === 'ArrowDown' ? 1 : -1)
        els[li]?.querySelector(`[data-i="${L.active}"]`)?.scrollIntoView({ block: 'nearest' })
        break
      case 'ArrowLeft':
        if (li) levels = levels.slice(0, li)
        break
      case 'ArrowRight':
      case 'Enter': {
        const it = L.items[L.active]
        if (!it || it === 'sep') break
        if (it.items) {
          activate(li, L.active)
          const sub = levels[li + 1]
          if (sub) sub.active = sub.items.findIndex(selectable)
        } else if (e.key === 'Enter') choose(it)
        break
      }
      default:
        return
    }
    e.preventDefault()
    e.stopPropagation()
  }

  onMount(() => {
    input?.focus()
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      menu.onclose?.()
    }
  })
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="catch" onpointerdown={close} onwheel={close} oncontextmenu={(e) => { e.preventDefault(); close() }}></div>
{#each levels as L, li (L.id)}
  <div class="menu" class:searchable={search && !li} role="menu" bind:this={els[li]} use:fit={li} style="left:{L.x}px; top:{L.y}px{L.max ? `; max-height:${L.max}px` : ''}">
    {#if search && !li}
      <div class="find">
        <span class="ic"><Glyph name="search" size={15} /></span>
        <input bind:this={input} value={q} oninput={(e) => setQuery(e.currentTarget.value)} placeholder={placeholder ?? t('searchMenu') + '…'} aria-label={t('searchMenu')} spellcheck="false" />
        <button class="clear" onclick={close} aria-label={t('close')}><span><Glyph name="close" size={24} /></span></button>
      </div>
    {/if}
    {#each L.items as it, i}
      {#if it === 'sep'}
        <div class="sep"></div>
      {:else}
        <button
          role="menuitem"
          data-i={i}
          class:active={L.active === i}
          class:danger={it.danger}
          disabled={it.disabled}
          onmousedown={(e) => search && e.preventDefault()}
          onpointerenter={(e) => !keyNav && !it.disabled && activate(li, i, e.currentTarget)}
          onpointermove={(e) => { if (keyNav && (e.movementX || e.movementY)) { keyNav = false; if (!it.disabled) activate(li, i, e.currentTarget) } }}
          onclick={(e) => (it.items ? activate(li, i, e.currentTarget) : choose(it))}
        >
          <span class="ic">
            {#if isChecked(it)}<Glyph name="check" size={14} />{:else if it.icon}<Glyph name={it.icon} size={15} />{:else if it.img}<img src={it.img} alt="" />{/if}
          </span>
          <span class="lb">{it.label}</span>
          {#if it.hint}<kbd>{it.hint}</kbd>{/if}
          {#if it.items}<span class="sub"><Glyph name="chevron" size={12} /></span>{/if}
        </button>
      {/if}
    {/each}
  </div>
{/each}

<style>
  .catch {
    position: fixed;
    inset: 0;
    z-index: 60;
  }
  .menu {
    animation: pop-in 0.1s ease-out;
    position: fixed;
    z-index: 61;
    min-width: 230px;
    max-height: calc(100vh - 8px);
    overflow-y: auto;
    padding: 5px;
    background: var(--bg2);
    border: 1px solid var(--border);
    border-radius: 8px;
    box-shadow: var(--shadow);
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
    background: var(--sel);
  }
  button:disabled {
    color: var(--text3);
  }
  .ic img {
    width: 16px;
    height: 16px;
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
  /* long hints (full paths in the tab list) are cut instead of widening the menu */
  kbd {
    margin-left: 14px;
    max-width: 360px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sub {
    color: var(--text3);
  }
  .danger,
  .danger .ic {
    color: var(--danger);
  }
  .searchable {
    --find-h: max(36px, calc(var(--fs) * 2.8));
    scroll-padding-top: calc(var(--find-h) + 5px);
  }
  /* sticky so it stays put while a long result list scrolls; icon lines up with the item icons */
  .find {
    position: sticky;
    top: -5px; /* sticky insets count from inside the menu's 5px padding */
    z-index: 1;
    display: flex;
    align-items: center;
    gap: 10px;
    height: var(--find-h);
    margin: -5px -5px 5px;
    padding-left: 11px;
    background: var(--bg2);
    border-bottom: 1px solid var(--border);
  }
  .find input {
    flex: 1;
    min-width: 0;
    height: 100%;
    padding: 0;
    border: none;
    background: transparent;
  }
  /* list-toolbar style: 40px wide, full height, 24px icon in a 32px circle, red on hover */
  .find .clear {
    width: 40px;
    height: 100%;
    min-height: 0;
    padding: 0;
    flex: none;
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
  .find .clear:hover {
    color: var(--danger);
  }
  .clear:hover span {
    background: color-mix(in srgb, var(--danger) 10%, transparent);
  }
  .sep {
    height: 1px;
    background: var(--border);
    margin: 4px 6px;
  }
</style>

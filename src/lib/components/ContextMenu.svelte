<script lang="ts">
  import { onMount } from 'svelte'
  import { app, type MenuItem } from '../store.svelte'
  import Glyph from './Glyph.svelte'

  type Item = Exclude<MenuItem, 'sep'>
  type Level = { id: number; items: MenuItem[]; x: number; y: number; active: number }

  let nextId = 0
  let levels: Level[] = $state([{ id: nextId++, items: app.menu!.items, x: app.menu!.x, y: app.menu!.y, active: -1 }])
  const els: HTMLDivElement[] = []

  function close() {
    app.menu = null
  }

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
    if (x + r.width > innerWidth - 4) x = li ? Math.max(4, levels[li - 1].x - r.width + 4) : Math.max(4, x - r.width)
    if (y + r.height > innerHeight - 4) y = Math.max(4, innerHeight - r.height - 4)
    L.x = x
    L.y = y
  }

  const selectable = (it: MenuItem) => it !== 'sep'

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
    switch (e.key) {
      case 'Escape':
        if (li) levels = levels.slice(0, li)
        else close()
        break
      case 'ArrowDown':
        L.active = step(1)
        break
      case 'ArrowUp':
        L.active = step(-1)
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
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="catch" onpointerdown={close} oncontextmenu={(e) => { e.preventDefault(); close() }}></div>
{#each levels as L, li (L.id)}
  <div class="menu" role="menu" bind:this={els[li]} use:fit={li} style="left:{L.x}px; top:{L.y}px">
    {#each L.items as it, i}
      {#if it === 'sep'}
        <div class="sep"></div>
      {:else}
        <button
          role="menuitem"
          data-i={i}
          class:active={L.active === i}
          class:danger={it.danger}
          onpointerenter={(e) => activate(li, i, e.currentTarget)}
          onclick={(e) => (it.items ? activate(li, i, e.currentTarget) : choose(it))}
        >
          <span class="ic">
            {#if isChecked(it)}<Glyph name="check" size={14} />{:else if it.icon}<Glyph name={it.icon} size={15} />{/if}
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
  .sub {
    color: var(--text3);
  }
  .danger,
  .danger .ic {
    color: var(--danger);
  }
  .sep {
    height: 1px;
    background: var(--border);
    margin: 4px 6px;
  }
</style>

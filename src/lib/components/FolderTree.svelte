<script lang="ts">
  // Folder tree for the sidebar. Children load lazily and the tree follows the active folder.
  import { tick, untrack } from 'svelte'
  import { api } from '../api'
  import { collator } from '../format'
  import { DRIVES, crumbs, driveTitle, samePath } from '../paths'
  import { activeTab, addTab, app, navigate, settings, sys } from '../store.svelte'
  import Glyph from './Glyph.svelte'
  import Icon from './Icon.svelte'

  type Node = { name: string; path: string }

  /** lowercased path -> path, for the open nodes */
  let expanded: Map<string, string> = $state.raw(new Map())
  let children: Map<string, Node[]> = $state.raw(new Map())
  let box: HTMLDivElement

  const current = $derived(activeTab()?.path ?? DRIVES)
  const key = (p: string) => p.toLowerCase()
  const roots = $derived(sys.drives.map((d) => ({ name: driveTitle(d), path: d.path })))

  async function load(path: string) {
    try {
      const list = (await api.listDir(path))
        .filter((e) => e.isDir && (settings.showHidden || !e.hidden))
        .map((e) => ({ name: e.name, path: e.path }))
        .sort((a, b) => collator.compare(a.name, b.name))
      children = new Map(children).set(key(path), list)
    } catch {
      children = new Map(children).set(key(path), [])
    }
  }

  function toggle(path: string, e?: Event) {
    e?.stopPropagation()
    const s = new Map(expanded)
    if (s.has(key(path))) s.delete(key(path))
    else {
      s.set(key(path), path)
      load(path) // always reload on expand, so the tree catches up with changes
    }
    expanded = s
  }

  function go(path: string, e: MouseEvent) {
    if (e.button === 1 || e.ctrlKey) addTab(app.activePane, path)
    else navigate(activeTab(), path)
  }

  // Follow the active folder: expand its ancestors and bring it into view
  $effect(() => {
    const p = current
    if (p === DRIVES) return
    const chain = crumbs(p).slice(1).map((c) => c.path)
    untrack(() => {
      const s = new Map(expanded)
      for (const c of chain.slice(0, -1)) s.set(key(c), c)
      expanded = s
    })
    Promise.all(chain.map((c) => load(c))).then(async () => {
      await tick()
      box?.querySelector('.on')?.scrollIntoView({ block: 'nearest' })
    })
  })

  // Hidden-files setting changed: reload what's open
  $effect(() => {
    settings.showHidden
    untrack(() => expanded.forEach((path) => load(path)))
  })
</script>

{#snippet node(n: Node, depth: number)}
  {@const open = expanded.has(key(n.path))}
  {@const kids = children.get(key(n.path))}
  <button
    class="tn"
    class:on={samePath(current, n.path)}
    style="padding-left:{depth * 12 + 4}px"
    data-drop={n.path}
    onclick={(e) => go(n.path, e)}
    onauxclick={(e) => go(n.path, e)}
    ondblclick={() => toggle(n.path)}
    title={n.path}
  >
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <span class="tw" class:open class:none={kids && !kids.length} onclick={(e) => toggle(n.path, e)}>
      <Glyph name="chevron" size={12} />
    </span>
    {#if depth === 0}<Icon kind="drive" size={16} />{:else}<Icon kind="folder" size={16} />{/if}
    <span class="ellipsis">{n.name}</span>
  </button>
  {#if open && kids}
    {#each kids as c (c.path)}{@render node(c, depth + 1)}{/each}
  {/if}
{/snippet}

<div class="tree" bind:this={box}>
  {#each roots as r (r.path)}{@render node(r, 0)}{/each}
</div>

<style>
  .tn {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 5px;
    padding-right: 8px;
    min-height: calc(var(--fs) * 2.2);
    border-radius: var(--radius);
    text-align: left;
    color: var(--text2);
  }
  .tn:hover {
    background: var(--hover);
    color: var(--text);
  }
  .tn.on {
    background: var(--sel-inactive);
    color: var(--text);
  }
  .tn .ellipsis {
    line-height: 2.1;
  }
  .tw {
    width: 16px;
    height: 16px;
    flex: none;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 4px;
    color: var(--text3);
    transition: transform 0.12s;
  }
  .tw:hover {
    background: var(--bg3);
  }
  .tw.open {
    transform: rotate(90deg);
  }
  .tw.none {
    visibility: hidden;
  }
</style>

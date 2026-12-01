<script lang="ts">
  import { app } from '../store.svelte'

  let el: HTMLDivElement
  let pos = $state({ x: app.menu!.x, y: app.menu!.y })

  $effect(() => {
    // keep inside the window
    const r = el.getBoundingClientRect()
    let { x, y } = app.menu!
    if (x + r.width > innerWidth - 4) x = Math.max(4, x - r.width)
    if (y + r.height > innerHeight - 4) y = Math.max(4, innerHeight - r.height - 4)
    pos = { x, y }
  })
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="catch" onpointerdown={() => (app.menu = null)} oncontextmenu={(e) => { e.preventDefault(); app.menu = null }}></div>
<div class="menu" bind:this={el} style="left:{pos.x}px; top:{pos.y}px">
  {#each app.menu!.items as it}
    {#if it === 'sep'}
      <div class="sep"></div>
    {:else}
      <button class:danger={it.danger} onclick={() => { app.menu = null; it.run() }}>
        <span>{it.label}</span>
        {#if it.hint}<kbd>{it.hint}</kbd>{/if}
      </button>
    {/if}
  {/each}
</div>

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
    gap: 24px;
    padding: 0 10px;
    min-height: calc(var(--fs) * 2.3);
    border-radius: 5px;
    text-align: left;
  }
  button:hover {
    background: var(--sel);
  }
  button span {
    flex: 1;
    line-height: 2.1;
  }
  .danger {
    color: var(--danger);
  }
  .sep {
    height: 1px;
    background: var(--border);
    margin: 4px 6px;
  }
</style>

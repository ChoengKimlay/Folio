<script lang="ts">
  // Progress for background jobs, toasts, and the drag ghost.
  import { api } from '../api'
  import { formatSize } from '../format'
  import { t, type Key } from '../i18n.svelte'
  import { basename, driveOf } from '../paths'
  import { app, jobs, toasts } from '../store.svelte'

  const list = $derived(Object.values(jobs))
  const dragMove = $derived(
    app.drag && app.drag.target && !app.drag.copy && app.drag.paths.every((p) => driveOf(p) === driveOf(app.drag!.target!)),
  )
</script>

<div class="stack">
  {#each list as j (j.id)}
    {@const pct = j.totalBytes ? (j.doneBytes / j.totalBytes) * 100 : j.totalItems ? (j.doneItems / j.totalItems) * 100 : 0}
    <div class="card">
      <div class="top">
        <b>{t(('job_' + j.kind) as Key)}</b>
        <span class="dim">{j.doneItems}/{j.totalItems}{#if j.totalBytes} · {formatSize(j.doneBytes)} / {formatSize(j.totalBytes)}{/if}</span>
        <button class="btn sm" onclick={() => api.cancelJob(j.id)}>{t('cancel')}</button>
      </div>
      <div class="bar"><span style="width:{pct}%"></span></div>
      <div class="cur ellipsis">{basename(j.current)}</div>
    </div>
  {/each}
  {#each toasts as m (m.id)}
    <div class="card toast" class:err={m.kind === 'error'}>{m.text}</div>
  {/each}
</div>

{#if app.drag}
  <div class="ghost" style="left:{app.drag.x + 14}px; top:{app.drag.y + 10}px">
    <b>{app.drag.paths.length}</b>
    {#if app.drag.target}
      · {t(dragMove ? 'dropMove' : 'dropCopy', { name: basename(app.drag.target) || app.drag.target })}
    {:else}
      · {basename(app.drag.paths[0])}{app.drag.paths.length > 1 ? ' …' : ''}
    {/if}
  </div>
{/if}

<style>
  .stack {
    position: fixed;
    right: 14px;
    bottom: 40px;
    z-index: 40;
    display: flex;
    flex-direction: column;
    gap: 8px;
    width: 340px;
    pointer-events: none;
  }
  .card {
    pointer-events: auto;
    background: var(--bg2);
    border: 1px solid var(--border);
    border-radius: 8px;
    box-shadow: var(--shadow);
    padding: 10px 12px;
  }
  .top {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .top .dim {
    flex: 1;
    color: var(--text2);
    font-size: 0.88em;
  }
  .sm {
    padding: 0 8px;
    font-size: 0.88em;
  }
  .bar {
    height: 5px;
    background: var(--bg3);
    border-radius: 3px;
    margin: 8px 0 4px;
    overflow: hidden;
  }
  .bar span {
    display: block;
    height: 100%;
    background: var(--accent);
    transition: width 0.15s;
  }
  .cur {
    font-size: 0.85em;
    color: var(--text3);
    line-height: 1.9;
  }
  .toast {
    white-space: pre-line;
    line-height: 1.8;
    word-break: break-word;
  }
  .toast.err {
    border-color: var(--danger);
  }
  .ghost {
    position: fixed;
    z-index: 70;
    pointer-events: none;
    background: var(--accent);
    color: #fff;
    padding: 2px 10px;
    border-radius: 6px;
    box-shadow: var(--shadow);
    white-space: nowrap;
    line-height: 2;
  }
</style>

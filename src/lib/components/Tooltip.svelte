<script lang="ts">
  // One styled tooltip for the whole app: any element with a `title`, or a button with only an `aria-label`
  // (icon buttons). The native title is held back while ours shows, so the two never stack.
  import { onMount } from 'svelte'

  let text = $state('')
  let pos = $state({ x: 0, y: 0, above: false })
  let tip: HTMLDivElement | undefined = $state()
  let el: HTMLElement | null = null
  let held: string | null = null // the title taken off `el`
  let timer = 0
  let lastHide = 0

  function source(t: EventTarget | null) {
    const n = (t as Element | null)?.closest?.('[title], button[aria-label], [role="button"][aria-label]')
    return n instanceof HTMLElement ? n : null
  }

  function hide() {
    clearTimeout(timer)
    if (el && held !== null && !el.hasAttribute('title')) el.setAttribute('title', held)
    if (text) lastHide = performance.now()
    el = null
    held = null
    text = ''
  }

  function show() {
    if (!el?.isConnected) return
    const s = held ?? el.getAttribute('aria-label') ?? ''
    if (!s.trim()) return
    const r = el.getBoundingClientRect()
    text = s
    pos = { x: r.left + r.width / 2, y: r.bottom + 6, above: r.bottom + 40 > innerHeight }
    if (pos.above) pos.y = r.top - 6
    // keep it on screen once its width is known
    requestAnimationFrame(() => {
      if (!tip) return
      const w = tip.offsetWidth
      pos.x = Math.min(Math.max(pos.x, w / 2 + 4), innerWidth - w / 2 - 4)
    })
  }

  function over(e: PointerEvent) {
    const n = source(e.target)
    if (n === el) return
    hide()
    // none while a button is held (dragging files or a pane) or for touch
    if (!n || e.buttons || e.pointerType === 'touch') return
    el = n
    held = n.getAttribute('title')
    n.removeAttribute('title')
    // a second tooltip right after one closed shows at once, like native toolbars
    timer = setTimeout(show, performance.now() - lastHide < 400 ? 0 : 450)
  }

  onMount(() => {
    const opts = { capture: true, passive: true }
    window.addEventListener('pointerover', over, opts)
    window.addEventListener('pointerdown', hide, opts)
    window.addEventListener('wheel', hide, opts)
    window.addEventListener('keydown', hide, opts)
    window.addEventListener('blur', hide)
    document.addEventListener('pointerleave', hide)
    return () => {
      hide()
      window.removeEventListener('pointerover', over, opts)
      window.removeEventListener('pointerdown', hide, opts)
      window.removeEventListener('wheel', hide, opts)
      window.removeEventListener('keydown', hide, opts)
      window.removeEventListener('blur', hide)
      document.removeEventListener('pointerleave', hide)
    }
  })
</script>

{#if text}
  <div class="tip" class:above={pos.above} bind:this={tip} style="left:{pos.x}px; top:{pos.y}px" role="tooltip">{text}</div>
{/if}

<style>
  /* above menus (61) and the window controls (55) */
  .tip {
    position: fixed;
    z-index: 70;
    transform: translateX(-50%);
    /* own width, not what's left right of `left` (it would shrink to a sliver near the edge) */
    width: max-content;
    max-width: min(420px, calc(100vw - 8px));
    padding: 4px 8px;
    border-radius: 6px;
    background: var(--bg3);
    color: var(--text);
    border: 1px solid var(--border);
    box-shadow: var(--shadow);
    font-size: 0.88em;
    line-height: 1.7;
    white-space: pre-line;
    overflow-wrap: anywhere;
    pointer-events: none;
    animation: in 0.1s ease-out;
  }
  .tip.above {
    transform: translate(-50%, -100%);
  }
  @keyframes in {
    from {
      opacity: 0;
    }
  }
</style>

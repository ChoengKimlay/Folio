<script lang="ts">
  import type { Kind } from '../format'

  let { kind, size = 18 }: { kind: Kind; size?: number } = $props()

  const color: Record<Kind, string> = {
    folder: '#e8b44f',
    drive: '#8a94a6',
    image: '#3dbb77',
    video: '#e5484d',
    audio: '#c46bdb',
    archive: '#c9894a',
    code: '#5b8def',
    pdf: '#e5484d',
    doc: '#3b7ddd',
    sheet: '#1f9d5c',
    slide: '#e07b39',
    text: '#8a94a6',
    exe: '#7c8bd9',
    font: '#a77bd8',
    file: '#8a94a6',
  }
  const label: Partial<Record<Kind, string>> = {
    pdf: 'PDF', doc: 'W', sheet: 'X', slide: 'P', code: '</>', archive: 'ZIP', exe: 'EXE', font: 'Aa',
  }
</script>

<svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" class="ic">
  {#if kind === 'folder'}
    <!-- back with its tab, a sheet of paper peeking out, then the lighter front with a highlight edge -->
    <path d="M2.5 6.2a1.8 1.8 0 0 1 1.8-1.8h4.4c.5 0 .9.2 1.3.5l1.6 1.4h8.1a1.8 1.8 0 0 1 1.8 1.8v10.1a1.8 1.8 0 0 1-1.8 1.8H4.3a1.8 1.8 0 0 1-1.8-1.8z" fill="#d99a2b" />
    <rect x="4.5" y="7.6" width="15" height="5" rx="0.8" fill="#fdf6e3" />
    <path d="M2.5 10.3c0-.9.7-1.6 1.6-1.6h15.8c.9 0 1.6.7 1.6 1.6v7.9a1.8 1.8 0 0 1-1.8 1.8H4.3a1.8 1.8 0 0 1-1.8-1.8z" fill="#f2bd4f" />
    <path d="M3.3 9.6h17.4" stroke="#f9d987" stroke-width="0.9" stroke-linecap="round" />
  {:else if kind === 'drive'}
    <!-- disk body, darker face plate with vent slots, green activity light -->
    <path d="M4.6 6.5c.3-.9 1.1-1.5 2-1.5h10.8c.9 0 1.7.6 2 1.5l2.1 6.5H2.5z" fill="#a7b0c0" />
    <rect x="2.5" y="12.5" width="19" height="7" rx="2" fill="#6b7486" />
    <path d="M2.5 13.2h19" stroke="#c6cdd8" stroke-width="0.8" />
    <path d="M5.5 16h1.2M8 16h1.2M10.5 16h1.2" stroke="#4b5262" stroke-width="1.3" stroke-linecap="round" />
    <circle cx="17.8" cy="16" r="1.2" fill="#3dbb77" />
  {:else}
    <path d="M5.5 2.5h8.5l5 5v13a1 1 0 0 1-1 1h-12.5a1 1 0 0 1-1-1v-17a1 1 0 0 1 1-1z" fill="var(--bg3)" stroke={color[kind]} stroke-width="1.3" />
    <path d="M14 2.5v4a1 1 0 0 0 1 1h4" fill="none" stroke={color[kind]} stroke-width="1.3" />
    {#if kind === 'image'}
      <circle cx="9.5" cy="11" r="1.6" fill={color.image} />
      <path d="M6.5 18.5l4-4.5 2.5 2.5 1.8-1.8 2.7 3.8z" fill={color.image} />
    {:else if kind === 'video'}
      <path d="M10 11v6l5-3z" fill={color.video} />
    {:else if kind === 'audio'}
      <path d="M10.5 18.2a1.7 1.7 0 1 1-1-1.6V10.5l5.5-1.2v6.9a1.7 1.7 0 1 1-1-1.6v-3.8l-3.5.8z" fill={color.audio} />
    {:else if kind === 'text'}
      <path d="M7.5 11h9M7.5 14h9M7.5 17h6" stroke={color.text} stroke-width="1.3" stroke-linecap="round" />
    {:else if label[kind]}
      <text x="12" y="17.6" text-anchor="middle" font-size={label[kind]!.length > 2 ? 5.2 : 7} font-weight="700" fill={color[kind]} font-family="Segoe UI, sans-serif">{label[kind]}</text>
    {/if}
  {/if}
</svg>

<style>
  .ic {
    flex: none;
    display: block;
  }
</style>

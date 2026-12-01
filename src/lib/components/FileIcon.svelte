<script lang="ts">
  // Windows' own icon for files (when enabled), Folio's drawn icons for folders, drives and fallbacks.
  import type { Entry } from '../api'
  import type { Kind } from '../format'
  import { nativeIcon } from '../icons.svelte'
  import { settings } from '../store.svelte'
  import Icon from './Icon.svelte'

  let { entry, kind, size = 18 }: { entry: Entry; kind: Kind; size?: number } = $props()
  const src = $derived(settings.nativeIcons && kind !== 'drive' ? nativeIcon(entry) : undefined)
</script>

{#if src}
  <!-- Windows icons are 48px bitmaps: past 64px they only get blurry -->
  <img {src} width={Math.min(size, 64)} height={Math.min(size, 64)} alt="" draggable="false" />
{:else}
  <Icon {kind} {size} />
{/if}

<style>
  img {
    flex: none;
    display: block;
    object-fit: contain;
  }
</style>

<script lang="ts">
  // Windows' own icon for files (when enabled), Folio's drawn icons for folders, drives and fallbacks.
  import type { Entry } from '../api'
  import type { Kind } from '../format'
  import { nativeIcon } from '../icons.svelte'
  import { settings } from '../store.svelte'
  import Icon from './Icon.svelte'

  let { entry, kind, size = 18 }: { entry: Entry; kind: Kind; size?: number } = $props()
  const native = $derived(settings.nativeIcons && kind !== 'drive')
  // large tiles get Windows' 256px icon when the type has one; the 48px one stops growing at 64px (it only blurs)
  const big = $derived(native && size > 64 ? nativeIcon(entry, true) : undefined)
  const src = $derived(big ?? (native ? nativeIcon(entry) : undefined))
  const px = $derived(Math.min(size, big ? 256 : 64))
</script>

{#if src}
  <img {src} width={px} height={px} alt="" draggable="false" />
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

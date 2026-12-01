// Windows shell thumbnails for grid tiles (pictures, videos, PDFs, folder previews),
// fetched in small batches for the tiles on screen.
import { SvelteMap } from 'svelte/reactivity'
import { api, type Entry } from './api'
import { IMAGE_PREVIEW } from './format'
import { isWin } from './paths'
import { sys } from './store.svelte'

const THUMB_EXT = new Set([...IMAGE_PREVIEW, 'mp4', 'mkv', 'mov', 'avi', 'webm', 'pdf'])
const KEEP = 400
const BATCH = 24
const QUEUE = 96

type Req = { path: string; size: number }
/** "path|modified|bucket" -> PNG data URL, or '' when Windows has none; insertion order = age */
const cache = new SvelteMap<string, string>()
/** Not yet sent, oldest first */
const waiting = new Map<string, Req>()
const inflight = new Set<string>()
let timer = false
let busy = false

async function flush() {
  timer = false
  if (busy || !waiting.size) return
  busy = true
  // newest first: those are the tiles on screen now; one call has one size
  const newest = [...waiting].reverse()
  const size = newest[0][1].size
  const batch = newest.filter(([, r]) => r.size === size).slice(0, BATCH)
  for (const [k] of batch) {
    waiting.delete(k)
    inflight.add(k)
  }
  const got = await api.thumbnails(batch.map(([, r]) => r.path), size).catch(() => ({}) as Record<string, string>)
  for (const [k, r] of batch) {
    inflight.delete(k)
    cache.set(k, got[r.path] ?? '')
    if (cache.size > KEEP) cache.delete(cache.keys().next().value!)
  }
  busy = false
  if (waiting.size) flush()
}

/**
 * The shell thumbnail for a tile `px` CSS pixels wide: a data URL, `undefined` while loading,
 * or '' when there is none (or the item is not on a local disk) and the usual icon should show.
 */
export function thumb(e: Entry, px: number): string | undefined {
  if (!isWin || !(e.isDir || THUMB_EXT.has(e.ext))) return ''
  if (!sys.drives.length) return undefined // filled once at startup; don't settle on '' before that
  const upper = e.path.toUpperCase()
  // only local disks: a network share or USB stick would stall on reading every file
  if (sys.drives.find((d) => upper.startsWith(d.path.toUpperCase()))?.kind !== 'fixed') return ''
  const size = px <= 96 ? 96 : 256
  const key = `${e.path}|${e.modified}|${size}`
  const v = cache.get(key)
  if (v !== undefined || waiting.has(key) || inflight.has(key)) return v
  waiting.set(key, { path: e.path, size })
  // a request pushed out is forgotten, and asked again when its tile renders again
  if (waiting.size > QUEUE) waiting.delete(waiting.keys().next().value!)
  if (!timer && !busy) {
    timer = true
    setTimeout(flush, 16)
  }
  return undefined
}

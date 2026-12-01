// Windows shell thumbnails for grid tiles (pictures, videos, PDFs, folder previews),
// fetched in small batches for the tiles on screen.
import { SvelteMap } from 'svelte/reactivity'
import { api, type Entry } from './api'
import { IMAGE_PREVIEW } from './format'
import { isWin } from './paths'
import { panes, settings, sys, ui } from './store.svelte'

const THUMB_EXT = new Set([...IMAGE_PREVIEW, 'mp4', 'mkv', 'mov', 'avi', 'webm', 'pdf'])
const KEEP = 400
const BATCH = 24
const QUEUE = 96
/** thumb() result for a cloud placeholder or linked folder: show the icon, never read the file */
export const UNSAFE = '-'

type Req = { path: string; size: number }
/** "path|modified|bucket" -> PNG data URL, '' when Windows has none, or UNSAFE */
const cache = new SvelteMap<string, string>()
/** Same keys, least recently used first. Plain, so render can touch it (the SvelteMap can't be written there). */
const recent = new Set<string>()
/** Not yet sent, oldest first */
const waiting = new Map<string, Req>()
const inflight = new Set<string>()
let timer = false
let busy = false

/** Paths from a per-pane `ui` hook, over the panes that are shown. */
const pathsOf = (hooks: (() => Entry[])[]) =>
  new Set(hooks.flatMap((f, i) => (i < settings.paneCount && panes[i].tabs.length ? f() : [])).map((e) => e.path))

/** Drop least recently used entries, but never one a pane has rendered: its tile would ask again at once. */
function trim() {
  if (recent.size <= KEEP) return
  const shown = pathsOf(ui.rendered)
  for (const k of recent) {
    if (recent.size <= KEEP) break
    if (shown.has(k.slice(0, k.indexOf('|')))) continue // '|' can't be in a Windows path
    recent.delete(k)
    cache.delete(k)
  }
}

async function flush() {
  timer = false
  if (busy || !waiting.size) return
  busy = true
  let batch: [string, Req][] = []
  try {
    // tiles on screen first, then the newest (the overscan rows just scrolled to); one call has one size
    const onScreen = pathsOf(ui.visible)
    const order = [...waiting].reverse().sort(([, a], [, b]) => +onScreen.has(b.path) - +onScreen.has(a.path))
    const size = order[0][1].size
    batch = order.filter(([, r]) => r.size === size).slice(0, BATCH)
    // a request pushed out is forgotten, and asked again when its tile renders again
    for (const [k] of order.slice(QUEUE)) waiting.delete(k)
    for (const [k] of batch) {
      waiting.delete(k)
      inflight.add(k)
    }
    // a failed or hung call caches nothing, so its tiles ask again
    let stop = 0
    const late = new Promise<null>((r) => (stop = setTimeout(r, 30_000, null)))
    const got = await Promise.race([api.thumbnails(batch.map(([, r]) => r.path), size), late]).catch(() => null)
    clearTimeout(stop)
    for (const [k, r] of batch) {
      if (!got) continue
      const v = got[r.path]
      cache.set(k, v === undefined ? '' : v || UNSAFE)
      recent.add(k)
    }
    trim()
  } catch {
    // like a failed call: nothing cached, and the rest of the queue still goes out below
  } finally {
    for (const [k] of batch) inflight.delete(k)
    busy = false
  }
  // deferred: a throw before the first await would otherwise recurse synchronously
  if (waiting.size && !timer) {
    timer = true
    setTimeout(flush, 16)
  }
}

/**
 * The shell thumbnail for a tile `px` CSS pixels wide: a data URL, `undefined` while loading,
 * UNSAFE when the item must not be read (show the icon only), or '' when there is none (or the
 * item is not on a local disk) and the usual tile shows.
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
  if (v !== undefined) {
    recent.delete(key)
    recent.add(key)
    return v
  }
  if (waiting.has(key) || inflight.has(key)) return undefined
  waiting.set(key, { path: e.path, size })
  if (!timer && !busy) {
    timer = true
    setTimeout(flush, 16)
  }
  return undefined
}

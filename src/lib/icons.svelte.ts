// Native Windows file icons, fetched in batches and cached for the session.
import { api, type Entry } from './api'
import { isWin } from './paths'

// Types whose icon lives in the file itself; everything else shares one icon per extension.
const OWN_ICON = new Set(['exe', 'lnk', 'ico', 'url', 'scr', 'cpl', 'msc', 'appref-ms'])

/** key -> PNG data URL, or '' when Windows has none */
const cache: Record<string, string> = $state({})
const requested = new Set<string>()
let pending: string[] = []

async function flush() {
  const keys = pending
  pending = []
  const r = await api.fileIcons(keys).catch(() => ({}) as Record<string, string>)
  for (const k of keys) cache[k] = r[k] ?? ''
}

/** The Windows icon for a file, or undefined while loading / for folders / off Windows. */
export function nativeIcon(e: Entry): string | undefined {
  if (!isWin || e.isDir) return undefined
  const key = OWN_ICON.has(e.ext) ? e.path : '.' + e.ext
  const v = cache[key]
  if (v === undefined && !requested.has(key)) {
    requested.add(key)
    if (!pending.length) setTimeout(flush, 16)
    pending.push(key)
  }
  return v || undefined
}

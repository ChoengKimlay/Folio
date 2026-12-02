// Native Windows file icons, fetched in batches and cached for the session.
import { api, type Entry } from './api'
import { isWin } from './paths'

// Types whose icon lives in the file itself; everything else shares one icon per extension.
const OWN_ICON = new Set(['exe', 'lnk', 'ico', 'url', 'scr', 'cpl', 'msc', 'appref-ms'])

/** key -> PNG data URL, or '' when Windows has none; big (256px) keys start with '@' */
const cache: Record<string, string> = $state({})
const requested = new Set<string>()
const pending: { small: string[]; big: string[] } = { small: [], big: [] }

async function flush(big: boolean) {
  const which = big ? 'big' : 'small'
  const keys = pending[which]
  pending[which] = []
  const r = await api.fileIcons(keys, big).catch(() => ({}) as Record<string, string>)
  for (const k of keys) cache[big ? '@' + k : k] = r[k] ?? ''
}

/** The Windows icon for a file, or undefined while loading / for folders / off Windows.
 *  `big`: the 256px icon for large tiles, undefined when the type has none (use the 48px one). */
export function nativeIcon(e: Entry, big = false): string | undefined {
  if (!isWin || e.isDir) return undefined
  const key = OWN_ICON.has(e.ext) ? e.path : '.' + e.ext
  const ck = big ? '@' + key : key
  const v = cache[ck]
  if (v === undefined && !requested.has(ck)) {
    requested.add(ck)
    const q = pending[big ? 'big' : 'small']
    if (!q.length) setTimeout(() => flush(big), 16)
    q.push(key)
  }
  return v || undefined
}

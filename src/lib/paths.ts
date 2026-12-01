import type { Drive } from './api'

export const DRIVES = '::drives'
/** Virtual folder: the Recycle Bin */
export const TRASH = '::trash'
export const isWin = navigator.userAgent.includes('Windows')

export function sepOf(p: string) {
  return p.includes('\\') || /^[A-Za-z]:/.test(p) ? '\\' : '/'
}

export function join(dir: string, name: string) {
  const s = sepOf(dir)
  return dir.endsWith(s) ? dir + name : dir + s + name
}

export function basename(p: string) {
  if (p === DRIVES) return ''
  const s = sepOf(p)
  const t = p.length > 1 && p.endsWith(s) ? p.slice(0, -1) : p
  const i = t.lastIndexOf(s)
  return i < 0 ? t : t.slice(i + 1) || t
}

const UNC_ROOT = /^\\\\[^\\]+\\[^\\]+\\?$/

export function isRoot(p: string) {
  return /^[A-Za-z]:\\?$/.test(p) || p === '/' || UNC_ROOT.test(p)
}

export function parent(p: string): string | null {
  if (p === DRIVES) return null
  if (p === TRASH) return DRIVES
  if (isRoot(p)) return DRIVES
  const s = sepOf(p)
  const t = p.endsWith(s) ? p.slice(0, -1) : p
  const i = t.lastIndexOf(s)
  if (i < 0) return DRIVES
  let par = t.slice(0, i)
  if (/^[A-Za-z]:$/.test(par)) par += '\\'
  if (par === '') par = '/'
  return par
}

export type Crumb = { label: string; path: string }

export function crumbs(p: string): Crumb[] {
  const out: Crumb[] = [{ label: '', path: DRIVES }]
  if (p === DRIVES) return out
  if (p === TRASH) return [...out, { label: '', path: TRASH }]
  const s = sepOf(p)
  let rest: string
  let acc: string
  const unc = p.match(/^(\\\\[^\\]+\\[^\\]+)(\\.*)?$/)
  if (unc) {
    acc = unc[1] + '\\'
    out.push({ label: unc[1], path: acc })
    rest = (unc[2] ?? '').slice(1)
  } else if (/^[A-Za-z]:/.test(p)) {
    acc = p.slice(0, 2) + '\\'
    out.push({ label: p.slice(0, 2).toUpperCase(), path: acc })
    rest = p.slice(3)
  } else {
    acc = '/'
    out.push({ label: '/', path: '/' })
    rest = p.slice(1)
  }
  for (const part of rest.split(s).filter(Boolean)) {
    acc = acc.endsWith(s) ? acc + part : acc + s + part
    out.push({ label: part, path: acc })
  }
  return out
}

export function samePath(a: string, b: string) {
  const n = (x: string) => {
    let y = x.length > 1 && /[\\/]$/.test(x) && !/^[A-Za-z]:\\$/.test(x) ? x.slice(0, -1) : x
    return isWin ? y.toLowerCase() : y
  }
  return n(a) === n(b)
}

/** True if `child` is `dir` or inside it */
export function isInside(child: string, dir: string) {
  if (samePath(child, dir)) return true
  const s = sepOf(dir)
  const d = dir.endsWith(s) ? dir : dir + s
  return isWin ? child.toLowerCase().startsWith(d.toLowerCase()) : child.startsWith(d)
}

/** "OS (C:)", or just "C:" when the volume has no name */
export function driveTitle(d: Drive) {
  return d.name ? `${d.name} (${d.label})` : d.label
}

export function driveOf(p: string) {
  const m = p.match(/^([A-Za-z]:)/)
  if (m) return m[1].toUpperCase()
  const u = p.match(/^(\\\\[^\\]+\\[^\\]+)/)
  return u ? u[1].toLowerCase() : '/'
}

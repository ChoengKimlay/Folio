import type { Entry } from './api'

/** Same normalization as the Rust side: NFC, drop zero-width chars (ZWSP is common in Khmer), lowercase. */
export function norm(s: string) {
  return s.normalize('NFC').replace(/[​-‍﻿]/g, '').toLowerCase()
}

export function makeMatcher(query: string): ((name: string) => boolean) | null {
  const q = norm(query.trim())
  if (!q) return null
  if (/[*?]/.test(q)) {
    const re = new RegExp(
      '^' + q.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$',
      'u',
    )
    return (n) => re.test(norm(n))
  }
  const terms = q.split(/\s+/).filter(Boolean)
  return (n) => {
    const x = norm(n)
    return terms.every((t) => x.includes(t))
  }
}

/** Subsequence fuzzy score for the command palette; -1 = no match. */
export function fuzzy(query: string, text: string) {
  const q = norm(query)
  const t = norm(text)
  if (!q) return 0
  const idx = t.indexOf(q)
  if (idx >= 0) return 1000 - idx - t.length * 0.1
  let score = 0
  let ti = 0
  let streak = 0
  for (const ch of q) {
    if (ch === ' ') continue
    const found = t.indexOf(ch, ti)
    if (found < 0) return -1
    streak = found === ti ? streak + 1 : 0
    score += 10 + streak * 5 - (found - ti)
    ti = found + 1
  }
  return score
}

// Khmer-aware, numeric ("file 2" < "file 10") collation. WebView2 ships ICU with Khmer rules.
export const collator = new Intl.Collator(['km', 'en'], { numeric: true, sensitivity: 'base' })

export function formatSize(n: number) {
  if (n < 1024) return `${n} B`
  const u = ['KB', 'MB', 'GB', 'TB', 'PB']
  let i = -1
  let v = n
  do {
    v /= 1024
    i++
  } while (v >= 1024 && i < u.length - 1)
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${u[i]}`
}

/** Short item count: 999, 1K, 77.1K, 1.7M. */
export function formatCount(n: number) {
  if (n < 1000) return String(n)
  const k = +(n / 1000).toFixed(n < 100_000 ? 1 : 0)
  // Promote after rounding so 999,999 reads 1M, not 1000K
  if (k < 1000) return `${k}K`
  const m = n / 1_000_000
  return `${+m.toFixed(m < 100 ? 1 : 0)}M`
}

const dateFmts = new Map<string, Intl.DateTimeFormat>()
export function formatDate(ms: number, lang: string) {
  if (!ms) return ''
  let f = dateFmts.get(lang)
  if (!f) {
    f = new Intl.DateTimeFormat(lang === 'km' ? 'km-KH' : 'en-GB', {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
    dateFmts.set(lang, f)
  }
  return f.format(ms)
}

export type Kind =
  | 'folder' | 'image' | 'video' | 'audio' | 'archive' | 'code' | 'pdf' | 'doc'
  | 'sheet' | 'slide' | 'text' | 'exe' | 'font' | 'file' | 'drive'

const EXT: Record<string, Kind> = {}
const add = (k: Kind, list: string) => list.split(' ').forEach((e) => (EXT[e] = k))
add('image', 'png jpg jpeg gif webp bmp svg ico tif tiff heic avif jfif psd')
add('video', 'mp4 mkv mov avi webm wmv flv m4v mpg mpeg 3gp')
add('audio', 'mp3 wav flac aac ogg m4a wma opus')
add('archive', 'zip rar 7z tar gz bz2 xz zst iso cab tgz')
add('code', 'js ts jsx tsx mjs cjs json rs py java kt dart go c h cpp hpp cs php rb swift html htm css scss less vue svelte sql sh ps1 bat cmd yml yaml toml xml gradle lua r')
add('pdf', 'pdf')
add('doc', 'doc docx odt rtf pages')
add('sheet', 'xls xlsx csv ods numbers')
add('slide', 'ppt pptx odp key')
add('text', 'txt md log ini cfg conf env srt')
add('exe', 'exe msi appx msix lnk dll apk')
add('font', 'ttf otf woff woff2')

export function kindOf(e: Pick<Entry, 'isDir' | 'ext'>): Kind {
  if (e.isDir) return 'folder'
  return EXT[e.ext] ?? 'file'
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const clusters = (s: string) => Array.from(graphemes.segment(s), (x) => x.segment)

/**
 * Split a long name for middle truncation ("very long na…me 2.pdf"): the head gets the ellipsis,
 * the tail (end of the name + extension) always stays visible. Splits on grapheme clusters so a
 * Khmer stack (consonant + coeng + subscript + vowel) is never cut apart. null = too short to split.
 */
export function splitName(name: string): [string, string] | null {
  if (name.length < 18) return null
  const g = clusters(name)
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 && name.length - dot <= 8 ? clusters(name.slice(dot)).length : 0
  const tail = ext + 4
  if (g.length - tail < 8) return null
  return [g.slice(0, -tail).join(''), g.slice(-tail).join('')]
}

export const IMAGE_PREVIEW = new Set('png jpg jpeg gif webp bmp svg ico avif jfif'.split(' '))
export const VIDEO_PREVIEW = new Set('mp4 webm mov m4v mkv'.split(' '))
export const AUDIO_PREVIEW = new Set('mp3 wav flac aac ogg m4a opus'.split(' '))
export const TEXT_PREVIEW = new Set(
  'txt md log ini cfg conf env srt csv js ts jsx tsx mjs cjs json rs py java kt dart go c h cpp hpp cs php rb swift html htm css scss less vue svelte sql sh ps1 bat cmd yml yaml toml xml gradle lua r gitignore editorconfig'.split(' '),
)

if (import.meta.env.DEV) {
  console.assert(formatCount(0) === '0')
  console.assert(formatCount(999) === '999')
  console.assert(formatCount(1000) === '1K')
  console.assert(formatCount(77_100) === '77.1K')
  console.assert(formatCount(1_700_000) === '1.7M')
}

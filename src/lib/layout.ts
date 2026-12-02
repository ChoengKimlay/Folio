// Pane layout tree: pure functions, no Svelte state (so they can be checked with plain node).

/** Pane layout as a split tree (FilePilot's split right / split bottom). Leaves are panes 0..n-1. */
export type Split = { pane: number } | { dir: 'row' | 'col'; kids: Split[]; sizes: number[] }
export const isLeaf = (s: Split): s is { pane: number } => 'pane' in s

/** Where a dragged pane lands on another: beside it on one side, or `center` to swap the two. */
export type Dock = 'left' | 'right' | 'top' | 'bottom' | 'center'

/** `tree` without pane `p`; a split left with one child becomes that child. */
function detach(s: Split, p: number): Split | null {
  if (isLeaf(s)) return s.pane === p ? null : s
  const kids: Split[] = []
  const sizes: number[] = []
  s.kids.forEach((k, i) => {
    const r = detach(k, p)
    if (r) {
      kids.push(r)
      sizes.push(s.sizes[i])
    }
  })
  return kids.length === 0 ? null : kids.length === 1 ? kids[0] : { dir: s.dir, kids, sizes }
}

/** Move pane `src` next to pane `dst` (or swap them). Pane numbers never change, only their places. */
export function dock(tree: Split, src: number, dst: number, where: Dock): Split {
  if (src === dst) return tree
  if (where === 'center') {
    const swap = (s: Split): Split =>
      isLeaf(s) ? { pane: s.pane === src ? dst : s.pane === dst ? src : s.pane } : { ...s, kids: s.kids.map(swap) }
    return swap(tree)
  }
  const rest = detach(tree, src)
  if (!rest) return tree
  const dir = where === 'left' || where === 'right' ? 'row' : 'col'
  const before = where === 'left' || where === 'top'
  const put = (s: Split): Split => {
    if (isLeaf(s)) return s.pane === dst ? { dir, kids: before ? [{ pane: src }, s] : [s, { pane: src }], sizes: [1, 1] } : s
    const i = s.kids.findIndex((k) => isLeaf(k) && k.pane === dst)
    // beside a pane in a split of the same direction: join that split, sharing dst's space
    if (i >= 0 && s.dir === dir) {
      const half = s.sizes[i] / 2
      return { dir, kids: s.kids.toSpliced(before ? i : i + 1, 0, { pane: src }), sizes: s.sizes.toSpliced(i, 1, half, half) }
    }
    return { ...s, kids: s.kids.map(put) }
  }
  return put(rest)
}

/** Which part of a pane's box the pointer is over: the outer third along an edge docks there, the middle swaps. */
export function dockAt(r: { left: number; top: number; width: number; height: number }, x: number, y: number): Dock {
  const rx = (x - r.left) / r.width
  const ry = (y - r.top) / r.height
  const edges: [number, Dock][] = [[rx, 'left'], [1 - rx, 'right'], [ry, 'top'], [1 - ry, 'bottom']]
  const [d, side] = edges.reduce((a, b) => (b[0] < a[0] ? b : a))
  return d < 0.3 ? side : 'center'
}

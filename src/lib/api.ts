import { invoke, convertFileSrc } from '@tauri-apps/api/core'

export type Entry = {
  name: string
  path: string
  isDir: boolean
  isLink: boolean
  hidden: boolean
  readonly: boolean
  size: number
  modified: number
  created: number
  ext: string
  /** Recycle Bin items: the folder the item was deleted from */
  origin?: string
}
export type BinItem = { id: string; name: string; originalParent: string; deletedMs: number; size: number; isDir: boolean }
export type Drive = {
  path: string
  /** "C:" */
  label: string
  /** Volume name, "" when none */
  name: string
  kind: 'fixed' | 'removable' | 'network' | 'cd' | 'other'
  total: number
  free: number
}
export type Place = { key: string; path: string }
export type Preview = { binary: boolean; text: string; truncated: boolean; size: number }
export type DirSize = { path: string; size: number; files: number; dirs: number }
/** A Windows shell menu item; `icon` is a PNG data URL */
export type ShellItem = { id: number; label: string; verb: string | null; icon: string | null; sep: boolean; items: ShellItem[] }
export type ShellMenu = { token: number; items: ShellItem[] }
export type JobKind = 'copy' | 'move' | 'trash' | 'delete' | 'compress' | 'extract'
export type ConflictPolicy = 'rename' | 'overwrite' | 'skip'
export type JobProgress = {
  id: number
  kind: JobKind
  totalBytes: number
  doneBytes: number
  totalItems: number
  doneItems: number
  current: string
}
export type JobDone = {
  id: number
  kind: JobKind
  errors: string[]
  cancelled: boolean
  dest: string | null
  sources: string[]
  /** [source, result] per item that fully succeeded; result is "" for the Recycle Bin */
  done: [string, string][]
}

export const api = {
  listDir: (path: string) => invoke<Entry[]>('list_dir', { path }),
  stat: (path: string) => invoke<Entry>('stat', { path }),
  resolvePath: (input: string) => invoke<{ dir: string; select: string | null }>('resolve_path', { input }),
  getDrives: () => invoke<Drive[]>('get_drives'),
  getPlaces: () => invoke<Place[]>('get_places'),
  diskSpace: (path: string) => invoke<{ free: number; total: number }>('disk_space', { path }),
  readPreview: (path: string, max?: number) => invoke<Preview>('read_preview', { path, max }),
  createFolder: (parent: string, name: string) => invoke<string>('create_folder', { parent, name }),
  createFile: (parent: string, name: string) => invoke<string>('create_file', { parent, name }),
  rename: (path: string, newName: string) => invoke<string>('rename_path', { path, newName }),
  /** `done`: [old path, final path] per renamed item (a name taken outside the batch gets "(2)") */
  bulkRename: (items: { path: string; name: string }[]) => invoke<{ errors: string[]; done: [string, string][] }>('bulk_rename', { items }),
  open: (path: string) => invoke<void>('open_path', { path }),
  openWith: (path: string) => invoke<void>('open_with', { path }),
  reveal: (path: string) => invoke<void>('reveal_in_system', { path }),
  terminal: (path: string) => invoke<void>('open_terminal', { path }),
  searchStart: (id: number, root: string, query: string, includeHidden: boolean) =>
    invoke<void>('search_start', { id, root, query, includeHidden }),
  searchCancel: (id: number) => invoke<void>('search_cancel', { id }),
  folderSize: (path: string) => invoke<DirSize>('folder_size', { path }),
  dirSizesStart: (key: string, paths: string[]) => invoke<number>('dir_sizes_start', { key, paths }),
  dirSizesCancel: (key: string) => invoke<void>('dir_sizes_cancel', { key }),
  checkConflicts: (sources: string[], dest: string) => invoke<string[]>('check_conflicts', { sources, dest }),
  startJob: (kind: JobKind, sources: string[], dest?: string, conflict?: ConflictPolicy) =>
    invoke<number>('start_job', { kind, sources, dest: dest ?? null, conflict: conflict ?? null }),
  cancelJob: (id: number) => invoke<void>('cancel_job', { id }),
  watch: (key: string, path: string) => invoke<void>('watch_dir', { key, path }),
  unwatch: (key: string) => invoke<void>('unwatch_dir', { key }),
  /** Explorer's own context menu; x/y are client coordinates in physical pixels.
   *  `background`: the menu for empty space in the folder `paths[0]`. Windows only. */
  shellMenu: (paths: string[], x: number, y: number, extended: boolean, background = false) =>
    invoke<void>('shell_menu', { paths, x, y, extended, background }),
  /** The shell's items as data, minus verbs Folio does itself; close the token when the menu closes. Windows only. */
  shellMenuItems: (paths: string[], background: boolean) => invoke<ShellMenu>('shell_menu_items', { paths, background }),
  shellMenuInvoke: (token: number, id: number) => invoke<void>('shell_menu_invoke', { token, id }),
  shellMenuClose: (token: number) => invoke<void>('shell_menu_close', { token }),
  /** Keys are ".ext" or a full path; values are PNG data URLs. Windows only. */
  /** Windows only: drag files out to another app (OLE); resolves when dropped or cancelled. */
  dragOut: (paths: string[]) => invoke<void>('drag_out', { paths }),
  fileIcons: (keys: string[], big = false) => invoke<Record<string, string>>('file_icons', { keys, big }),
  /** Shell thumbnails (folders: Windows' contents preview) as PNG data URLs; paths with none are absent. Windows only. */
  thumbnails: (paths: string[], size: number) => invoke<Record<string, string>>('thumbnails', { paths, size }),
  /** Make "<name> - Shortcut.lnk" files in `dir`. Windows only. */
  createShortcuts: (targets: string[], dir: string) => invoke<string[]>('create_shortcuts', { targets, dir }),
  binList: () => invoke<BinItem[]>('bin_list'),
  /** Returns [id, message] per item that couldn't be restored */
  binRestore: (ids: string[]) => invoke<[string, string][]>('bin_restore', { ids }),
  binPurge: (ids: string[]) => invoke<void>('bin_purge', { ids }),
}

export const fileSrc = (path: string) => convertFileSrc(path)

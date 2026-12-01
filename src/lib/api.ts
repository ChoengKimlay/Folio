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
}
export type Drive = { path: string; label: string; total: number; free: number }
export type Place = { key: string; path: string }
export type Preview = { binary: boolean; text: string; truncated: boolean; size: number }
export type DirSize = { path: string; size: number; files: number; dirs: number }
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
  bulkRename: (items: { path: string; name: string }[]) => invoke<string[]>('bulk_rename', { items }),
  open: (path: string) => invoke<void>('open_path', { path }),
  openWith: (path: string) => invoke<void>('open_with', { path }),
  reveal: (path: string) => invoke<void>('reveal_in_system', { path }),
  terminal: (path: string) => invoke<void>('open_terminal', { path }),
  searchStart: (root: string, query: string, includeHidden: boolean) =>
    invoke<number>('search_start', { root, query, includeHidden }),
  searchCancel: () => invoke<void>('search_cancel'),
  folderSize: (path: string) => invoke<DirSize>('folder_size', { path }),
  dirSizesStart: (paths: string[]) => invoke<number>('dir_sizes_start', { paths }),
  dirSizesCancel: () => invoke<void>('dir_sizes_cancel'),
  checkConflicts: (sources: string[], dest: string) => invoke<string[]>('check_conflicts', { sources, dest }),
  startJob: (kind: JobKind, sources: string[], dest?: string, conflict?: ConflictPolicy) =>
    invoke<number>('start_job', { kind, sources, dest: dest ?? null, conflict: conflict ?? null }),
  cancelJob: (id: number) => invoke<void>('cancel_job', { id }),
  watch: (key: string, path: string) => invoke<void>('watch_dir', { key, path }),
  unwatch: (key: string) => invoke<void>('unwatch_dir', { key }),
  /** Explorer's own context menu; x/y are client coordinates in physical pixels. Windows only. */
  shellMenu: (paths: string[], x: number, y: number, extended: boolean) =>
    invoke<void>('shell_menu', { paths, x, y, extended }),
  /** Keys are ".ext" or a full path; values are PNG data URLs. Windows only. */
  fileIcons: (keys: string[]) => invoke<Record<string, string>>('file_icons', { keys }),
}

export const fileSrc = (path: string) => convertFileSrc(path)

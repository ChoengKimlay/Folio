// The settings list (Settings → Options): one row per setting, in display order.
import { DIR_ORDER_LABEL, GROUP_LABEL } from './commands'
import { t, type Key, type Lang } from './i18n.svelte'
import { FONT_MAX, FONT_MIN, MAX_PANES, setPaneCount, settings, updateTitle, type GroupBy, type Settings, type ViewMode } from './store.svelte'

export type Opt = {
  id: string
  label: Key
  desc: Key
  indent?: boolean
} & (
  | { kind: 'toggle'; get: () => boolean; set: (v: boolean) => void }
  // choices is a function so labels follow the language; labels are final text (language names are not i18n keys)
  | { kind: 'choice'; get: () => string; set: (v: string) => void; choices: () => { value: string; label: string }[] }
  | { kind: 'step'; get: () => number; set: (v: number) => void; min: number; max: number }
  | { kind: 'slider'; get: () => number; set: (v: number) => void; min: number; max: number; step: number }
  | { kind: 'custom' } // rendered by Settings.svelte: theme chips, accent swatches
)

type BoolKey = { [K in keyof Settings]: Settings[K] extends boolean ? K : never }[keyof Settings]

const toggle = (id: BoolKey, label: Key, desc: Key): Opt => ({
  id, label, desc, kind: 'toggle', get: () => settings[id], set: (v) => (settings[id] = v),
})

const VIEWS: [ViewMode, Key][] = [['details', 'viewDetails'], ['tree', 'viewTree'], ['list', 'viewList'], ['grid', 'viewGrid']]

export const options: Opt[] = [
  {
    id: 'lang', label: 'language', desc: 'desc_lang', kind: 'choice',
    get: () => settings.lang,
    set: (v) => { settings.lang = v as Lang; queueMicrotask(updateTitle) },
    choices: () => [{ value: 'km', label: 'ខ្មែរ (Khmer)' }, { value: 'en', label: 'English' }],
  },
  { id: 'theme', label: 'theme', desc: 'desc_theme', kind: 'custom' },
  { id: 'accent', label: 'accent', desc: 'desc_accent', kind: 'custom' },
  {
    id: 'fontSize', label: 'textSize', desc: 'desc_fontSize', kind: 'step', min: FONT_MIN, max: FONT_MAX,
    get: () => settings.fontSize, set: (v) => (settings.fontSize = v),
  },
  {
    id: 'rowSpacing', label: 'rowSpacing', desc: 'desc_rowSpacing', kind: 'slider', min: 0, max: 4, step: 1,
    get: () => settings.rowSpacing, set: (v) => (settings.rowSpacing = v),
  },
  toggle('altRows', 'altRows', 'desc_altRows'),
  toggle('dimInactive', 'dimInactive', 'desc_dimInactive'),
  toggle('showExt', 'showExt', 'desc_showExt'),
  toggle('showHidden', 'showHidden', 'desc_showHidden'),
  toggle('nativeIcons', 'nativeIcons', 'desc_nativeIcons'),
  toggle('shellItems', 'shellItems', 'desc_shellItems'),
  toggle('checkboxes', 'showCheckboxes', 'desc_checkboxes'),
  {
    id: 'view', label: 'view', desc: 'desc_view', kind: 'choice',
    get: () => settings.view, set: (v) => (settings.view = v as ViewMode),
    choices: () => VIEWS.map(([value, label]) => ({ value, label: t(label) })),
  },
  {
    id: 'groupBy', label: 'groupBy', desc: 'desc_groupBy', kind: 'choice',
    get: () => settings.groupBy, set: (v) => (settings.groupBy = v as GroupBy),
    choices: () => Object.entries(GROUP_LABEL).map(([value, label]) => ({ value, label: t(label) })),
  },
  {
    id: 'dirOrder', label: 'dirOrder', desc: 'desc_dirOrder', kind: 'choice',
    get: () => settings.dirOrder, set: (v) => (settings.dirOrder = v as Settings['dirOrder']),
    choices: () => Object.entries(DIR_ORDER_LABEL).map(([value, label]) => ({ value, label: t(label) })),
  },
  {
    id: 'paneCount', label: 'layout', desc: 'desc_paneCount', kind: 'choice',
    get: () => String(settings.paneCount), set: (v) => setPaneCount(Number(v)),
    choices: () => Array.from({ length: MAX_PANES }, (_, i) => ({ value: String(i + 1), label: t(('layout' + (i + 1)) as Key) })),
  },
  toggle('askTrash', 'askTrash', 'desc_askTrash'),
  toggle('autoSizes', 'autoSizes', 'desc_autoSizes'),
  toggle('vimKeys', 'vimKeys', 'desc_vimKeys'),
  toggle('previewWrap', 'wordWrap', 'desc_previewWrap'),
  toggle('previewLines', 'lineNumbers', 'desc_previewLines'),
]

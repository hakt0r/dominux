import { normalize_config } from './config.js'
const SOURCE_LABELS = Object.freeze({
  desktop: 'Applications',
  path: 'Commands',
  hosts: 'SSH hosts',
  files: 'Files',
  media: 'Media',
  collections: 'Collections',
  system: 'Launcher commands',
})
const split_ws = (text) => String(text ?? '').trim().split(/\s+/).filter((part) => part !== '')
const split_list = (text) => String(text ?? '').split(',').map((part) => part.trim()).filter((part) => part !== '')
const join_list = (value) => (Array.isArray(value) ? value.join(', ') : '')
const row = (fields) => Object.freeze({ detail: '', value: null, action: null, ...fields })
const toggle_rows = (config, plugins = []) => {
  const declared = Array.isArray(plugins) ? plugins : [],
    labels = new Map()
  for (const plugin of declared) {
    for (const source of plugin.sources ?? []) labels.set(source.id, `${source.label} (${plugin.label})`)
  }
  return Object.keys(config.sources ?? {}).map((name) =>
    row({
      key: `sources.${name}`,
      label: SOURCE_LABELS[name] ?? labels.get(name) ?? name,
      detail: SOURCE_LABELS[name] === undefined ? 'plugin source' : 'catalog source',
      kind: 'toggle',
      value: config.sources[name] !== false,
    })
  )
}
const plugin_rows = (config, plugins = []) => {
  const declared = Array.isArray(plugins) ? plugins : [],
    disabled = Array.isArray(config.plugins?.disabled) ? config.plugins.disabled : [],
    known = new Set(declared.map((plugin) => plugin.id)),
    enabled_rows = declared.map((plugin) =>
      row({
        key: `plugins.disabled:${plugin.id}`,
        label: plugin.label,
        detail: plugin.path === '' ? 'plugin' : `plugin · ${plugin.path}`,
        kind: 'toggle',
        value: !disabled.includes(plugin.id),
      })
    ),
    disabled_rows = disabled.filter((id) => !known.has(id)).map((id) =>
      row({
        key: `plugins.disabled:${id}`,
        label: id,
        detail: 'plugin · disabled',
        kind: 'toggle',
        value: false,
      })
    )
  return [...enabled_rows, ...disabled_rows]
}
const general_rows = (config) => [
  row({ key: 'maxRows', label: 'Visible rows', detail: '3 to 40', kind: 'number', value: String(config.maxRows) }),
  row({
    key: 'terminal',
    label: 'Terminal command',
    detail: 'space separated argv',
    kind: 'text',
    value: (config.terminal ?? []).join(' '),
  }),
  row({
    key: 'desktopEnv',
    label: 'Desktop names',
    detail: 'comma separated, empty shows all',
    kind: 'text',
    value: join_list(config.desktopEnv ?? []),
  }),
]
const file_rows = (config) => [
  row({
    key: 'files.depth',
    label: 'Folder depth',
    detail: '0 to 8',
    kind: 'number',
    value: String(config.files?.depth ?? 4),
  }),
  row({
    key: 'files.limit',
    label: 'File limit',
    detail: '1 to 20000',
    kind: 'number',
    value: String(config.files?.limit ?? 4000),
  }),
  row({
    key: 'mediaDirs',
    label: 'Media folders',
    detail: 'comma separated, empty uses user dirs',
    kind: 'text',
    value: join_list(config.mediaDirs ?? []),
  }),
  row({
    key: 'plugins.dirs',
    label: 'Plugin folders',
    detail: 'comma separated, ~ allowed',
    kind: 'text',
    value: join_list(config.plugins?.dirs ?? []),
  }),
]
const action_rows = () => [
  row({
    key: '__save',
    label: 'Save changes',
    detail: 'write launcher.json and rebuild',
    kind: 'action',
    action: 'save',
  }),
  row({ key: '__cancel', label: 'Cancel', detail: 'discard changes', kind: 'action', action: 'cancel' }),
]
export const create_settings_dialog = ({ config = normalize_config({}), plugins = [] } = {}) => ({
  rows: Object.freeze([
    ...toggle_rows(config, plugins),
    ...general_rows(config),
    ...file_rows(config),
    ...plugin_rows(config, plugins),
    ...action_rows(),
  ]),
  index: 0,
  actions: Object.freeze([...(config.actions ?? [])]),
  usagePath: config.usagePath ?? null,
})
const replace_row = (rows, index, next) => rows.map((entry, at) => (at === index ? next : entry))
const clamp = (value, count) => Math.max(0, Math.min(value, Math.max(0, count - 1)))
const editable = (entry) => entry.kind === 'text' || entry.kind === 'number'
const toggled = (entry) => ({ ...entry, value: !(entry.value === true) })
const edit_value = (entry, value) => ({ ...entry, value })
const values_of = (rows) => Object.fromEntries(rows.map((entry) => [entry.key, entry.value]))
const sources_of = (rows) =>
  Object.fromEntries(
    rows
      .filter((entry) => entry.key.startsWith('sources.'))
      .map((entry) => [entry.key.slice(8), entry.value !== false]),
  )
const disabled_of = (rows) =>
  rows.filter((entry) => entry.key.startsWith('plugins.disabled:') && entry.value === false).map((entry) =>
    entry.key.slice('plugins.disabled:'.length)
  )
export const dialog_config = (state) => {
  const values = values_of(state.rows),
    mediaDirs = split_list(values.mediaDirs),
    desktopEnv = split_list(values.desktopEnv)
  return normalize_config({
    sources: sources_of(state.rows),
    terminal: split_ws(values.terminal),
    desktopEnv: desktopEnv.length === 0 ? null : desktopEnv,
    maxRows: Number(values.maxRows),
    files: { depth: Number(values['files.depth']), limit: Number(values['files.limit']) },
    mediaDirs: mediaDirs.length === 0 ? null : mediaDirs,
    plugins: { dirs: split_list(values['plugins.dirs']), disabled: disabled_of(state.rows) },
    actions: [...state.actions],
    usagePath: state.usagePath ?? undefined,
  })
}
const move = (state, index) => {
  const next = clamp(index, state.rows.length)
  return next === state.index ? null : { ...state, index: next }
}
const run_row = (state) => {
  const entry = state.rows[state.index]
  if (entry.kind === 'toggle') {
    return {
      changed: true,
      state: { ...state, rows: replace_row(state.rows, state.index, toggled(entry)) },
      effect: null,
    }
  }
  if (entry.kind === 'action') {
    if (entry.action === 'cancel') return { changed: true, state: null, effect: null }
    return { changed: true, state: null, effect: Object.freeze({ type: 'settings', config: dialog_config(state) }) }
  }
  const moved = move(state, state.index + 1)
  return { changed: moved !== null, state: moved ?? state, effect: null }
}
export const dialog_key = (state, event = {}) => {
  if (state === null || state === undefined) return { changed: false, state: null, effect: null }
  const entry = state.rows[state.index]
  const unchanged = { changed: false, state, effect: null }
  switch (event.type) {
    case 'dismiss':
      return { changed: true, state: null, effect: null }
    case 'step': {
      const moved = move(state, state.index + (Number(event.delta) || 0))
      return moved === null ? unchanged : { changed: true, state: moved, effect: null }
    }
    case 'select': {
      const moved = move(state, Number(event.index) || 0)
      return moved === null ? unchanged : { changed: true, state: moved, effect: null }
    }
    case 'next': {
      const moved = move(state, state.index + 1)
      return moved === null ? unchanged : { changed: true, state: moved, effect: null }
    }
    case 'prev': {
      const moved = move(state, state.index - 1)
      return moved === null ? unchanged : { changed: true, state: moved, effect: null }
    }
    case 'run':
      return run_row(state)
    case 'append': {
      const text = String(event.text ?? '')
      if (entry.kind === 'toggle' && text === ' ') {
        return {
          changed: true,
          state: { ...state, rows: replace_row(state.rows, state.index, toggled(entry)) },
          effect: null,
        }
      }
      if (!editable(entry) || text === '') return unchanged
      if (entry.kind === 'number' && !/^[0-9]+$/.test(text)) return unchanged
      const next = edit_value(entry, `${entry.value}${text}`)
      return { changed: true, state: { ...state, rows: replace_row(state.rows, state.index, next) }, effect: null }
    }
    case 'query': {
      if (!editable(entry)) return unchanged
      const next = edit_value(entry, String(event.text ?? ''))
      return { changed: true, state: { ...state, rows: replace_row(state.rows, state.index, next) }, effect: null }
    }
    case 'backspace': {
      if (!editable(entry)) return unchanged
      const value = String(entry.value ?? '')
      if (value === '') return unchanged
      const next = edit_value(entry, value.slice(0, -1))
      return { changed: true, state: { ...state, rows: replace_row(state.rows, state.index, next) }, effect: null }
    }
    default:
      return unchanged
  }
}
export const dialog_view = (state) => {
  if (state === null || state === undefined) return null
  return Object.freeze({
    title: 'Launcher settings',
    index: state.index,
    total: state.rows.length,
    rows: Object.freeze(
      state.rows.map((entry, at) =>
        Object.freeze({
          key: entry.key,
          label: entry.label,
          detail: entry.detail,
          kind: entry.kind,
          value: entry.kind === 'toggle' ? entry.value === true : String(entry.value ?? ''),
          active: at === state.index,
        })
      ),
    ),
  })
}

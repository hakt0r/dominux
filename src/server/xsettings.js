// xsettings — the server's own _XSETTINGS_S0 manager, so toolkits relayout
// when the UI scale changes.

import { change_property } from 'rt:x11/server/properties.js'
import { notify_property } from 'rt:x11/server/events.js'
import { set_owner } from 'rt:x11/server/selections.js'
import { default_attributes } from 'rt:x11/server/windows.js'

const SETTINGS_ATOM = '_XSETTINGS_SETTINGS'
const SELECTION_ATOM = '_XSETTINGS_S0'
const MANAGER_ATOM = 'RESOURCE_MANAGER'
const STRING_ATOM = 'STRING'
const FIRST_WINDOW_ID = 0x101
const HEADER_SIZE = 12
const BYTE_ORDER = 0
const UNSCALED_DPI = 96 * 1024
const CURSOR_SIZE = 24
const DEFAULT_ICON_THEME = 'hicolor'
const DEFAULT_SCALE = Object.freeze({ milli: 1000, dpi: 96, icon_theme: DEFAULT_ICON_THEME })

const encoder = new TextEncoder()

const SETTINGS = Object.freeze([
  { name: 'Gdk/WindowScalingFactor', kind: 0, value: ({ milli }) => Math.round(milli / 1000) },
  { name: 'Gdk/UnscaledDPI', kind: 0, value: () => UNSCALED_DPI },
  { name: 'Xft/DPI', kind: 0, value: ({ dpi }) => Math.round(dpi * 1024) },
  { name: 'Xft/Antialias', kind: 0, value: () => 1 },
  { name: 'Xft/Hinting', kind: 0, value: () => 1 },
  { name: 'Xft/HintStyle', kind: 1, value: () => 'hintslight' },
  { name: 'Xft/RGBA', kind: 1, value: () => 'rgb' },
  { name: 'Gtk/CursorThemeSize', kind: 0, value: ({ milli }) => Math.round((CURSOR_SIZE * milli) / 1000) },
  { name: 'Net/IconThemeName', kind: 1, value: ({ icon_theme }) => icon_theme },
])

const pad4 = (size) => (size + 3) & ~3

const finite_or = (value, fallback) => (Number.isFinite(value) ? value : fallback)

const theme_of = (value, fallback) => {
  const name = String(value ?? '').trim()
  return name === '' ? fallback : name
}

const scale_of = (scale, icon_theme = DEFAULT_ICON_THEME) => ({
  milli: finite_or(scale?.milli, DEFAULT_SCALE.milli),
  dpi: finite_or(scale?.dpi, DEFAULT_SCALE.dpi),
  icon_theme: theme_of(scale?.icon_theme ?? scale?.iconTheme, icon_theme),
})

const encode_setting = (setting, scale) => {
  const value = setting.value(scale)
  const text = setting.kind === 0 ? null : encoder.encode(value)
  const number = setting.kind === 0 ? Math.round(value) : 0
  return { name: encoder.encode(setting.name), kind: setting.kind, number, text }
}

const value_size = (setting) => (setting.text === null ? 4 : 4 + pad4(setting.text.length))

const setting_size = (setting) => 4 + pad4(setting.name.length) + 4 + value_size(setting)

const write_value = (out, view, at, setting) => {
  if (setting.text === null) {
    view.setUint32(at, setting.number, true)
    return at + 4
  }
  view.setUint32(at, setting.text.length, true)
  out.set(setting.text, at + 4)
  return at + 4 + pad4(setting.text.length)
}

const write_setting = (out, view, at, setting, serial) => {
  view.setUint8(at, setting.kind)
  view.setUint16(at + 2, setting.name.length, true)
  out.set(setting.name, at + 4)
  const value_at = at + 4 + pad4(setting.name.length) + 4
  view.setUint32(value_at - 4, serial, true)
  return write_value(out, view, value_at, setting)
}

const build_bytes = (scale, serial) => {
  const encoded = SETTINGS.map((setting) => encode_setting(setting, scale))
  const size = encoded.reduce((total, setting) => total + setting_size(setting), HEADER_SIZE)
  const out = new Uint8Array(size)
  const view = new DataView(out.buffer)
  view.setUint8(0, BYTE_ORDER)
  view.setUint32(4, serial, true)
  view.setUint32(8, encoded.length, true)
  encoded.reduce((at, setting) => write_setting(out, view, at, setting, serial), HEADER_SIZE)
  return out
}

const window_record = (state, id) => ({
  type: 'window',
  id,
  owner: 0,
  parent: state.screen.root,
  children: [],
  x: 0,
  y: 0,
  width: 1,
  height: 1,
  borderWidth: 0,
  depth: 24,
  class: 1,
  visual: state.screen.rootVisual,
  mapped: false,
  attributes: { ...default_attributes(state.resources.get(state.screen.root)), overrideRedirect: true },
  properties: new Map(),
  redirect: null,
  xsettings: true,
})

const find_window = (state) => {
  for (const record of state.resources.values()) if (record.xsettings === true) return record
  return null
}

const free_window_id = (state) => {
  let id = FIRST_WINDOW_ID
  while (state.resources.has(id)) id += 1
  return id
}

const create_window = (state) => {
  const record = window_record(state, free_window_id(state))
  state.resources.set(record.id, record)
  return record
}

const ensure_window = (state) => find_window(state) ?? create_window(state)

const own_selection = (state, window) =>
  set_owner(state, state.atoms.intern(SELECTION_ATOM), window.id, state.time)

const write_root_dpi = (state, scale) => {
  const root = state.resources.get(state.screen.root)
  const atom = state.atoms.intern(MANAGER_ATOM)
  const text = encoder.encode(`Xft.dpi:\t${Math.round(scale.dpi)}\n`)
  change_property(state, root, atom, state.atoms.intern(STRING_ATOM), 8, text, 0)
  notify_property(state, root, atom, state.time, false)
}

const publish = (state, window, scale, serial) => {
  const atom = state.atoms.intern(SETTINGS_ATOM)
  change_property(state, window, atom, atom, 8, build_bytes(scale, serial), 0)
  notify_property(state, window, atom, state.time, false)
  write_root_dpi(state, scale)
}

const is_state = (state) =>
  state !== null && typeof state === 'object' &&
  state.resources instanceof Map && state.selections instanceof Map &&
  state.screen !== undefined && state.atoms !== undefined

export const create_xsettings = (options = {}) => {
  const state = options?.state ?? null
  const icon_theme = theme_of(options?.iconTheme ?? options?.icon_theme, DEFAULT_ICON_THEME)
  let serial = 0
  let applied = null

  const bytes = (scale) => build_bytes(scale_of(scale, icon_theme), serial)

  const apply = (scale) => {
    if (!is_state(state)) return false
    const next = scale_of(scale, icon_theme)
    const changed = applied === null || applied.milli !== next.milli || applied.dpi !== next.dpi ||
      applied.icon_theme !== next.icon_theme
    serial = (serial + 1) >>> 0
    applied = next
    const window = ensure_window(state)
    own_selection(state, window)
    publish(state, window, next, serial)
    return changed
  }

  return { apply, bytes }
}

// provider — the contract every tray element implements. A provider owns one
// piece of system state (network, bluetooth, energy) and turns it into a bar
// element plus a menu model. It never touches X11 or the webview directly.

const KINDS = Object.freeze(['action', 'radio', 'toggle', 'meter', 'label', 'input', 'secret', 'select'])
const TONES = Object.freeze(['accent', 'text', 'dim', 'violet', 'good', 'warn', 'bad'])
const ID_SHAPE = /^[a-z][a-z0-9-]*$/
const DEFAULT_INTERVAL = 5000
const MIN_INTERVAL = 250
const EMPTY_OPTIONS = Object.freeze([])

const text_of = (value) => String(value ?? '').trim()
const tone_of = (value) => (TONES.includes(value) ? value : 'text')
const clamp_unit = (value) => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.max(0, Math.min(1, parsed)) : 0
}
const optional_unit = (value) => (value === null || value === undefined ? null : clamp_unit(value))
const optional_flag = (value) => (value === null || value === undefined ? null : value === true)

const pair_of = (value) =>
  Array.isArray(value) && value.length >= 2 ? Object.freeze([clamp_unit(value[0]), clamp_unit(value[1])]) : null

const levels_of = (value) => {
  if (value === null || typeof value !== 'object') return null
  const sink = pair_of(value.sink)
  const source = pair_of(value.source)
  return sink === null && source === null ? null : Object.freeze({ sink, source })
}

const badge_of = (value) => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.max(0, Math.trunc(parsed)) : 0
}

const options_of = (raw) =>
  Array.isArray(raw)
    ? Object.freeze(raw.map((option) => Object.freeze({
      value: text_of(option?.value),
      label: text_of(option?.label ?? option?.value),
      checked: option?.checked === true,
    })))
    : EMPTY_OPTIONS

const FIELD_KINDS = Object.freeze(['input', 'secret', 'select'])
const value_of = (raw) => (FIELD_KINDS.includes(raw.kind) ? text_of(raw.value) : optional_unit(raw.value))

const submenu_of = (raw) => {
  if (!Array.isArray(raw) || raw.length === 0) return EMPTY_OPTIONS
  return Object.freeze(raw.map((entry) =>
    Array.isArray(entry) ? section('', entry) : section(entry?.title ?? '', entry?.items ?? [])))
}

export const normalize_item = (raw = {}) => {
  const normalized = {
    kind: KINDS.includes(raw.kind) ? raw.kind : 'action',
    action: text_of(raw.action),
    name: text_of(raw.name),
    label: text_of(raw.label),
    detail: text_of(raw.detail),
    icon: text_of(raw.icon),
    trailing: text_of(raw.trailing),
    more: text_of(raw.more),
    value: value_of(raw),
    options: options_of(raw.options),
    tone: tone_of(raw.tone),
    checked: optional_flag(raw.checked),
    disabled: raw.disabled === true,
  }
  const image = text_of(raw.image)
  if (image !== '') normalized.image = image
  const mnemonic = text_of(raw.mnemonic)
  if (mnemonic !== '') normalized.mnemonic = mnemonic
  const accessible = text_of(raw.accessible)
  if (accessible !== '') normalized.accessible = accessible
  const submenu = submenu_of(raw.submenu)
  if (submenu.length > 0) normalized.submenu = submenu
  return Object.freeze(normalized)
}

export const item = (raw) => normalize_item(raw)

export const section = (title, items = []) =>
  Object.freeze({ title: text_of(title), items: Object.freeze(items.map(normalize_item)) })

export const menu = (raw = {}) => {
  const sections = Array.isArray(raw.sections) ? raw.sections : []
  return Object.freeze({
    title: text_of(raw.title),
    subtitle: text_of(raw.subtitle),
    icon: text_of(raw.icon),
    footer: text_of(raw.footer),
    width: Math.max(220, Math.min(420, Number(raw.width) || 320)),
    sections: Object.freeze(
      sections.map((entry) =>
        Array.isArray(entry) ? section('', entry) : section(entry?.title ?? '', entry?.items ?? []),
      ),
    ),
  })
}

const require_id = (id) => {
  if (!ID_SHAPE.test(String(id))) throw new Error(`tray: provider id must match ${ID_SHAPE}`)
  return String(id)
}

const require_function = (name, value) => {
  if (typeof value !== 'function') throw new Error(`tray: provider ${name} must be a function`)
  return value
}

export const normalize_element = (raw = {}) =>
  Object.freeze({
    text: text_of(raw.text),
    tone: tone_of(raw.tone),
    title: text_of(raw.title),
    level: optional_unit(raw.level),
    levels: levels_of(raw.levels),
    badge: badge_of(raw.badge),
    pulse: raw.pulse === true,
  })

export const create_provider = (spec = {}) => {
  const id = require_id(spec.id)
  const update = spec.update === undefined ? null : require_function('update', spec.update)
  const menu_of = require_function('menu', spec.menu)
  const element_of = require_function('element', spec.element)
  const act = spec.act === undefined ? null : require_function('act', spec.act)
  const interval = Math.max(MIN_INTERVAL, Number(spec.interval) || DEFAULT_INTERVAL)
  let updated_at = null

  return Object.freeze({
    id,
    title: text_of(spec.title ?? id),
    icon: text_of(spec.icon),
    interval,
    async refresh(now = Date.now(), force = false) {
      if (update === null) return
      if (!force && updated_at !== null && now - updated_at < interval) return
      updated_at = now
      await update({ now })
    },
    element() {
      return normalize_element(element_of())
    },
    menu() {
      return menu_of()
    },
    async act(action, fields = null) {
      if (act === null) return false
      await act(String(action), fields)
      return true
    },
  })
}

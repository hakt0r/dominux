import { noop } from '../async.js'
import { text_of } from './value.js'
export const KINDS = Object.freeze([
  'action',
  'radio',
  'toggle',
  'meter',
  'slider',
  'label',
  'input',
  'secret',
  'select',
])
export const TONES = Object.freeze(['accent', 'text', 'dim', 'violet', 'good', 'warn', 'bad'])
export const FIELD_KINDS = Object.freeze(['input', 'secret', 'select'])
const ID_SHAPE = /^[a-z][a-z0-9-]*$/
const DEFAULT_INTERVAL = 5000
const MIN_INTERVAL = 250
const EMPTY_OPTIONS = Object.freeze([])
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
    ? Object.freeze(raw.map((option) =>
      Object.freeze({
        value: text_of(option?.value),
        label: text_of(option?.label ?? option?.value),
        checked: option?.checked === true,
      })
    ))
    : EMPTY_OPTIONS
const slider_max = (raw) => {
  const max = Number(raw.max)
  return Number.isFinite(max) && max > 0 ? max : 1
}
const slider_value = (raw, max) => {
  const value = Number(raw.value)
  return Number.isFinite(value) ? Math.max(0, Math.min(max, value)) : 0
}
const value_of = (raw, kind, max) => {
  if (FIELD_KINDS.includes(kind)) return text_of(raw.value)
  return kind === 'slider' ? slider_value(raw, max) : optional_unit(raw.value)
}
const section_of = (entry) =>
  Array.isArray(entry) ? section('', entry) : section(entry?.title ?? '', entry?.items ?? [])
const submenu_of = (raw) => !Array.isArray(raw) || raw.length === 0 ? EMPTY_OPTIONS : Object.freeze(raw.map(section_of))
export const normalize_item = (raw = {}) => {
  const kind = KINDS.includes(raw.kind) ? raw.kind : 'action'
  const max = kind === 'slider' ? slider_max(raw) : undefined
  const normalized = {
    kind,
    action: text_of(raw.action),
    name: text_of(raw.name),
    label: text_of(raw.label),
    detail: text_of(raw.detail),
    icon: text_of(raw.icon),
    trailing: text_of(raw.trailing),
    more: text_of(raw.more),
    value: value_of(raw, kind, max),
    options: options_of(raw.options),
    tone: tone_of(raw.tone),
    checked: optional_flag(raw.checked),
    disabled: raw.disabled === true,
  }
  if (max !== undefined) normalized.max = max
  if (raw.pending === true) normalized.pending = true
  for (const key of ['image', 'mnemonic', 'accessible', 'icon_action', 'icon_accessible']) {
    const value = text_of(raw[key])
    if (value !== '') normalized[key] = value
  }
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
    width: Math.max(220, Math.min(640, Number(raw.width) || 320)),
    sections: Object.freeze(sections.map(section_of)),
  })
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
const require_id = (id) => {
  if (!ID_SHAPE.test(String(id))) throw new Error(`tray: provider id must match ${ID_SHAPE}`)
  return String(id)
}
const require_function = (name, value) => {
  if (typeof value !== 'function') throw new Error(`tray: provider ${name} must be a function`)
  return value
}
export const create_change_signal = () => {
  const listeners = new Set()
  const notify = () => {
    for (const listener of [...listeners]) Promise.resolve().then(() => listener()).catch(noop)
  }
  return Object.freeze({
    on_change(listener) {
      if (typeof listener !== 'function') return noop
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    notify,
  })
}
export const create_refresher = ({ interval = DEFAULT_INTERVAL, run, due = null }) => {
  let updated_at = null
  let running = null
  let pending = null
  const is_due = (now, force) =>
    force || (due !== null && due(now) === true) || updated_at === null || now - updated_at >= interval
  const start = (now) => {
    updated_at = now
    const task = (async () => run(now))()
    const settled = task.finally(() => {
      if (running === settled) running = null
    })
    running = settled
    return settled
  }
  const refresher = (now = Date.now(), force = false) => {
    if (running === null) return is_due(now, force) ? start(now) : Promise.resolve(false)
    if (!is_due(now, force)) return Promise.resolve(false)
    if (pending === null) {
      const request = { now, force }
      request.promise = running.catch(noop).then(() => {
        pending = null
        return refresher(request.now, request.force)
      })
      pending = request
    } else {
      pending.now = Math.max(pending.now, now)
      pending.force = pending.force || force
    }
    return pending.promise
  }
  return refresher
}
export const create_provider = (spec = {}) => {
  const id = require_id(spec.id)
  const update = spec.update === undefined ? null : require_function('update', spec.update)
  const menu_of = require_function('menu', spec.menu)
  const element_of = require_function('element', spec.element)
  const act = spec.act === undefined ? null : require_function('act', spec.act)
  const due = spec.due === undefined ? null : require_function('due', spec.due)
  const interval = Math.max(MIN_INTERVAL, Number(spec.interval) || DEFAULT_INTERVAL)
  const refresher = update === null
    ? () => Promise.resolve(false)
    : create_refresher({
      interval,
      due,
      run: async (now) => {
        await update({ now })
        return true
      },
    })
  return Object.freeze({
    id,
    title: text_of(spec.title ?? id),
    icon: text_of(spec.icon),
    interval,
    refresh: refresher,
    element() {
      return normalize_element(element_of())
    },
    menu() {
      return menu_of()
    },
    act(action, fields = null) {
      if (act === null) return false
      const result = act(String(action), fields)
      return result !== null && typeof result === 'object' && typeof result.then === 'function'
        ? result.then(() => true, (error) => {
          throw error
        })
        : true
    },
  })
}

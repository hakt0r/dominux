import { normalize_item } from '../provider.js'
export const TITLE = 'Network'
export const ICON = '󰖩'
export const WIDTH = 340
const MAX_WIDTH = 420
const LABEL_PX = 7.8
const DETAIL_PX = 6.6
const ROW_PX = 92
const ACTION_PX = 26
const TRAILING_PX = 16
const SECTION_PX = 36
const HEADER_PX = 92
const DIALOG_KINDS = new Set(['input', 'secret', 'select'])
const the_text = (value) => String(value ?? '').trim()
const units = (value) => [...String(value ?? '')].length
const option = (entry) =>
  Object.freeze({ value: the_text(entry?.value), label: the_text(entry?.label), checked: entry?.checked === true })
const dialog_item = (raw) =>
  Object.freeze({
    kind: raw.kind,
    action: '',
    label: the_text(raw.label),
    detail: the_text(raw.detail),
    icon: '',
    trailing: '',
    more: '',
    tone: 'text',
    checked: raw.checked === true ? true : null,
    value: raw.value ?? '',
    disabled: raw.disabled === true,
    name: the_text(raw.name),
    options: Object.freeze((Array.isArray(raw.options) ? raw.options : []).map(option)),
    placeholder: the_text(raw.placeholder),
  })
export const item = (raw) => (DIALOG_KINDS.has(raw.kind) ? dialog_item(raw) : normalize_item(raw))
export const section = (title, items = []) => Object.freeze({ title: the_text(title), items: Object.freeze(items) })
const trailing_px = (entry) => entry.trailing === '' ? 0 : units(entry.trailing) * DETAIL_PX + TRAILING_PX
const extra_px = (entry) => (entry.more === '' ? 0 : ACTION_PX) + trailing_px(entry)
const item_px = (entry) =>
  Math.max(
    units(entry.label) * LABEL_PX + ROW_PX + extra_px(entry),
    units(entry.detail) * DETAIL_PX + ROW_PX + extra_px(entry),
  )
const section_px = (entry) =>
  Math.max(
    entry.title === '' ? 0 : units(entry.title) * LABEL_PX + SECTION_PX,
    ...entry.items.map(item_px),
  )
export const fitted_width = (sections, raw = {}) => {
  const live = sections.filter((entry) => entry !== null && entry !== undefined)
  const base = Number(raw.width) || WIDTH
  const header = Math.max(
    units(raw.title) * 8.4 + HEADER_PX,
    units(raw.subtitle) * DETAIL_PX + HEADER_PX,
  )
  const widest = Math.max(header, ...live.map(section_px))
  return Math.max(base, Math.min(MAX_WIDTH, Math.ceil(widest)))
}
export const menu = (raw) => {
  const sections = (Array.isArray(raw.sections) ? raw.sections : []).filter((entry) => entry !== null)
  return Object.freeze({
    title: the_text(raw.title),
    subtitle: the_text(raw.subtitle),
    icon: the_text(raw.icon),
    width: Math.max(220, Math.min(MAX_WIDTH, Number(raw.width) || WIDTH)),
    sections: Object.freeze(sections),
  })
}
export const hide_row = (label) => item({ action: 'nav:back', label, icon: '󰁍', tone: 'dim' })

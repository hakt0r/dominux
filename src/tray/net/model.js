import { normalize_item } from '../provider.js'

export const TITLE = 'Network'
export const ICON = '󰖩'
export const FOOTER = 'NetworkManager'
export const WIDTH = 340

const DIALOG_KINDS = new Set(['input', 'secret', 'select'])

export const the_text = (value) => String(value ?? '').trim()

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

export const menu = (raw) =>
  Object.freeze({
    title: the_text(raw.title),
    subtitle: the_text(raw.subtitle),
    icon: the_text(raw.icon),
    footer: the_text(raw.footer),
    width: Math.max(220, Math.min(420, Number(raw.width) || 320)),
    sections: Object.freeze(raw.sections.filter((entry) => entry !== null)),
  })

export const hide_row = (label) => item({ action: 'nav:back', label, icon: '󰁍', tone: 'dim' })

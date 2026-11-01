// menu — com.canonical.dbusmenu is a tree of `(ia{sv}av)` nodes. This module
// turns one tree into the tray kit's flat menu model and sends clicks back as
// `Event(id, 'clicked', …)`; it never renders anything.

import { item, menu, section } from '../provider.js'

export const MENU_IFACE = 'com.canonical.dbusmenu'
export const ACTION_PREFIX = 'menu:'

const ROOT_ID = 0
const INFINITE_DEPTH = -1
const CLICKED = 'clicked'
const CLICK_DATA = Object.freeze({ signature: 'i', value: 0 })

const ROW_GLYPHS = Object.freeze({ action: '󰅂', toggle: '󰄬', radio: '󰄯' })

const the_error = (error) => error

const text = (value) => String(value ?? '').trim()

export const prop_value = (props, name) => {
  if (props instanceof Map) return unwrap(props.get(name))
  if (props !== null && typeof props === 'object') return unwrap(props[name])
  return undefined
}

const unwrap = (value) => (value !== null && typeof value === 'object' && 'value' in value ? value.value : value)

const node_props = (node) => (Array.isArray(node) ? node[1] : new Map())
const node_id = (node) => (Array.isArray(node) ? node[0] : ROOT_ID)
const variant_value = (entry) => (entry !== null && typeof entry === 'object' && 'value' in entry ? entry.value : entry)
const children_of = (node) => (Array.isArray(node) && Array.isArray(node[2]) ? node[2].map(variant_value) : [])

const is_visible = (props) => prop_value(props, 'visible') !== false

const is_submenu = (props) => text(prop_value(props, 'children-display')) === 'submenu'

const is_separator = (props) => text(prop_value(props, 'type')) === 'separator'

const toggle_kind = (props) => {
  const type = text(prop_value(props, 'toggle-type'))
  if (type === 'radio') return 'radio'
  return type === '' ? 'action' : 'toggle'
}

const is_checked = (props) => Number(prop_value(props, 'toggle-state')) === 1

const row_of = (node) => {
  const props = node_props(node)
  if (is_separator(props)) return item({ kind: 'label', label: '' })
  const kind = toggle_kind(props)
  const icon_name = text(prop_value(props, 'icon-name'))
  return item({
    kind,
    action: `${ACTION_PREFIX}${node_id(node)}`,
    label: text(prop_value(props, 'label')),
    icon: icon_name === '' ? '' : ROW_GLYPHS[kind],
    checked: kind === 'action' ? null : is_checked(props),
    disabled: prop_value(props, 'enabled') === false,
  })
}

const visible_children = (node) => children_of(node).filter((child) => is_visible(node_props(child)))

const rows_of = (node) => visible_children(node).map(row_of)

const split_sections = (root) => {
  const sections = []
  let pending = []
  const flush = () => {
    if (pending.length === 0) return
    sections.push(section('', pending))
    pending = []
  }
  for (const child of visible_children(root)) {
    const props = node_props(child)
    if (!is_submenu(props)) {
      pending.push(row_of(child))
      continue
    }
    flush()
    sections.push(section(text(prop_value(props, 'label')), rows_of(child)))
  }
  flush()
  return sections
}

export const to_menu_model = (root, { title = '', subtitle = '', icon = '', footer = '' } = {}) =>
  menu({ title, subtitle, icon, footer, sections: split_sections(root) })

const layout_of = (body) => (Array.isArray(body) && Array.isArray(body[1]) ? body[1] : null)

const parse_action = (action) => {
  const raw = String(action ?? '')
  if (!raw.startsWith(ACTION_PREFIX)) return null
  const id = Number(raw.slice(ACTION_PREFIX.length))
  return Number.isInteger(id) && id >= 0 ? id : null
}

export const create_menu_client = ({ bus, service, path, now = Date.now }) => {
  let about_to_show = true

  const invoke = (member, signature, body) =>
    bus.call({ destination: service, path, interface: MENU_IFACE, member, signature, body }).catch(the_error)

  const prime = async () => !((await invoke('AboutToShow', 'i', [ROOT_ID])) instanceof Error)

  const model = async (header = {}) => {
    if (about_to_show) about_to_show = await prime()
    const reply = await invoke('GetLayout', 'uias', [ROOT_ID, INFINITE_DEPTH, []])
    if (reply instanceof Error) return reply
    const root = layout_of(reply)
    if (root === null) return new Error('sni: malformed GetLayout reply')
    return to_menu_model(root, header)
  }

  const select = async (action) => {
    const id = parse_action(action)
    if (id === null) return new Error(`sni: unknown menu action ${text(action)}`)
    const reply = await invoke('Event', 'isvu', [id, CLICKED, CLICK_DATA, now() >>> 0])
    return reply instanceof Error ? reply : true
  }

  return Object.freeze({ path, model, select })
}

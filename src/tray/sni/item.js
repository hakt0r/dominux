// item — one org.kde.StatusNotifierItem. It owns the properties the bar needs
// (title, status, pixmap, menu path) and forwards clicks to the owning service.
// Errors are values: a dead item simply reports false and keeps its last state.

import { decode_icon, FALLBACK_GLYPH } from './icon.js'
import { create_menu_client, prop_value } from './menu.js'

export const ITEM_IFACES = Object.freeze(['org.kde.StatusNotifierItem', 'org.freedesktop.StatusNotifierItem'])
export const ITEM_PATH = '/StatusNotifierItem'

const STATUSES = Object.freeze(['Active', 'Passive', 'NeedsAttention'])
const PASSIVE = 'Passive'
const DEFAULT_IFACE = ITEM_IFACES[0]

const the_error = (error) => error
const text = (value) => String(value ?? '').trim()
const has_props = (props) => (props instanceof Map ? props.size > 0 : Object.keys(props ?? {}).length > 0)

const read_props = async (bus, service, path) => {
  for (const iface of ITEM_IFACES) {
    const reply = await bus
      .get_all_properties({ destination: service, path, interface: iface })
      .catch(the_error)
    if (!(reply instanceof Error) && has_props(reply)) return { iface, props: reply }
  }
  return new Error(`sni: ${service}${path} exposes no StatusNotifierItem properties`)
}

const status_of = (value) => (STATUSES.includes(value) ? value : PASSIVE)

const tooltip_of = (value) => {
  if (!Array.isArray(value)) return ''
  const [, , title, subtitle] = value
  return [text(title), text(subtitle)].filter((part) => part !== '').join(' · ')
}

const apply = (state, { iface, props }) => {
  const id = text(prop_value(props, 'Id'))
  return {
    iface,
    id,
    title: text(prop_value(props, 'Title')) || id || state.service,
    status: status_of(text(prop_value(props, 'Status'))),
    icon_name: text(prop_value(props, 'IconName')),
    icon: decode_icon(prop_value(props, 'IconPixmap')),
    menu: text(prop_value(props, 'Menu')),
    tooltip: tooltip_of(prop_value(props, 'ToolTip')),
    item_is_menu: prop_value(props, 'ItemIsMenu') === true,
  }
}

const initial_state = (service) => ({
  iface: DEFAULT_IFACE,
  service,
  id: '',
  title: service,
  status: PASSIVE,
  icon_name: '',
  icon: null,
  menu: '',
  tooltip: '',
  item_is_menu: false,
})

const record_of = (state, key) =>
  Object.freeze({
    id: state.id === '' ? key : state.id,
    key,
    title: state.title,
    status: state.status,
    icon: state.icon,
    glyph: state.icon === null ? FALLBACK_GLYPH : '',
  })

export const create_item = ({ bus, service, path = ITEM_PATH, now = Date.now }) => {
  const key = `${service}:${path}`
  let state = initial_state(service)
  let client = null
  let client_path = ''

  const ensure_client = () => {
    if (client === null || client_path !== state.menu) {
      client_path = state.menu
      client = create_menu_client({ bus, service, path: state.menu, now })
    }
    return client
  }

  const refresh = async () => {
    const found = await read_props(bus, service, path)
    if (found instanceof Error) return found
    state = { ...apply(state, found), service }
    return true
  }

  const invoke_click = async (member, x, y) => {
    const body = [Math.trunc(Number(x) || 0), Math.trunc(Number(y) || 0)]
    const reply = await bus
      .call({ destination: service, path, interface: state.iface, member, signature: 'ii', body })
      .catch(the_error)
    return reply instanceof Error ? reply : true
  }

  const menu = async () => {
    if (state.menu === '') return new Error(`sni: ${key} has no menu`)
    return ensure_client().model({ title: state.title, icon: FALLBACK_GLYPH })
  }

  const select = async (action) => {
    if (state.menu === '') return new Error(`sni: ${key} has no menu`)
    return ensure_client().select(action)
  }

  return Object.freeze({
    key,
    service,
    path,
    refresh,
    activate: (x, y) => invoke_click('Activate', x, y),
    secondary: (x, y) => invoke_click('SecondaryActivate', x, y),
    menu,
    select,
    record: () => record_of(state, key),
    get menu_path() {
      return state.menu
    },
  })
}

// menu — com.canonical.dbusmenu is a tree of `(ia{sv}av)` nodes. This module
// turns one tree into the tray kit's menu model, resolves menu icons, sends
// clicks and open/close events back as `Event(id, …)` and keeps a revision
// cache fed by LayoutUpdated / ItemsPropertiesUpdated. It never renders.

import { icon_data_uri } from '../../icon/uri.js'
import {
  ACTION_PREFIX,
  CLOSE_PREFIX,
  INFINITE_DEPTH,
  OPEN_PREFIX,
  ROOT_ID,
  apply_props_update,
  icon_nodes,
  parse_tree,
  to_menu_model as tree_model,
} from './menu-tree.js'
import { prop_value, text_of } from './props.js'

export { ACTION_PREFIX, CLOSE_PREFIX, OPEN_PREFIX }
export { prop_value }
export { to_menu_model } from './menu-tree.js'

export const MENU_IFACE = 'com.canonical.dbusmenu'
export const MENU_IFACE_LEGACY = 'com.canonical.dbusmenu'
export const PROPERTIES_IFACE = 'org.freedesktop.DBus.Properties'

const CLICK_DATA = Object.freeze({ signature: 'i', value: 0 })
const MAX_REVISIONS = 8
const ITEM_PROPS = Object.freeze(['Version', 'TextDirection', 'Status', 'IconThemePath'])

const the_error = (error) => error
const the_null = () => null
const noop = () => {}

const layout_of = (body) => (Array.isArray(body) && Array.isArray(body[1]) ? body[1] : null)

const parse_action = (action) => {
  const raw = String(action ?? '')
  const parse_id = (tail) => {
    const id = Number(tail)
    return Number.isInteger(id) && id >= 0 ? id : null
  }
  if (raw.startsWith(OPEN_PREFIX)) {
    const id = parse_id(raw.slice(OPEN_PREFIX.length))
    return id === null ? null : { id, event: 'opened' }
  }
  if (raw.startsWith(CLOSE_PREFIX)) {
    const id = parse_id(raw.slice(CLOSE_PREFIX.length))
    return id === null ? null : { id, event: 'closed' }
  }
  if (!raw.startsWith(ACTION_PREFIX)) return null
  const tail = raw.slice(ACTION_PREFIX.length)
  if (tail.endsWith(':opened')) {
    const id = parse_id(tail.slice(0, -':opened'.length))
    return id === null ? null : { id, event: 'opened' }
  }
  if (tail.endsWith(':closed')) {
    const id = parse_id(tail.slice(0, -':closed'.length))
    return id === null ? null : { id, event: 'closed' }
  }
  const id = parse_id(tail)
  return id === null ? null : { id, event: 'clicked' }
}

const resolve_menu_icons = async (tree, options) => {
  if (options.resolver === null || options.resolver === undefined) return new Map()
  const nodes = icon_nodes(tree).filter((node) => {
    const data = prop_value(node.props, 'icon-data')
    return !(Array.isArray(data) && data.length > 0)
  })
  const uris = new Map()
  const theme_path = [options.theme_path ?? '', options.menu_theme_path ?? '']
    .filter((part) => part !== '')
    .join(':')
  await Promise.all(nodes.map(async (node) => {
    const name = text_of(prop_value(node.props, 'icon-name'))
    if (name === '') return
    const found = await Promise.resolve()
      .then(() => options.resolver.resolve(name, {
        theme: options.theme,
        themePath: theme_path,
        target: options.target,
        scale: options.scale,
        color: options.color,
      }))
      .catch(the_null)
    if (found === null || found === undefined) return
    if (typeof found.data_uri === 'string' && found.data_uri !== '') {
      uris.set(node.id, found.data_uri)
      return
    }
    if (found.rgba === undefined) return
    const uri = icon_data_uri(found, 'png')
    if (typeof uri === 'string' && uri !== '') uris.set(node.id, uri)
  }))
  return uris
}

const properties_of = (raw) => {
  const props = {}
  for (const name of ITEM_PROPS) props[name] = prop_value(raw, name) ?? (name === 'TextDirection' ? 'ltr' : '')
  return Object.freeze({
    Version: Math.trunc(Number(props.Version) || 0),
    TextDirection: text_of(props.TextDirection) || 'ltr',
    Status: text_of(props.Status),
    IconThemePath: text_of(props.IconThemePath),
  })
}

export const create_menu_client = ({
  bus,
  service,
  path,
  now = Date.now,
  resolver = null,
  icon_resolver = null,
  target = 22,
  scale = 1,
  theme = 'hicolor',
  color = '#ffffff',
  theme_path = '',
} = {}) => {
  let root_primed = false
  let root_supported = true
  const failed_nodes = new Set()
  let last_revision = null
  let tree = null
  let dirty = true
  let seq = 0
  const revisions = new Map()
  const pending_updates = []
  const listeners = new Set()
  let menu_properties = null
  let menu_theme_path = ''
  let stopped = false

  const invoke = (member, signature, body) =>
    bus.call({ destination: service, path, interface: MENU_IFACE, member, signature, body }).catch(the_error)

  const prime_root = async () => {
    if (!root_supported || root_primed) return root_supported
    root_primed = true
    const reply = await invoke('AboutToShow', 'i', [ROOT_ID])
    if (reply instanceof Error) {
      root_supported = false
      return false
    }
    return true
  }

  const about_to_show = async (id = ROOT_ID) => {
    const node = Math.trunc(Number(id) || 0)
    if (node === ROOT_ID) return prime_root()
    if (failed_nodes.has(node)) return false
    const reply = await invoke('AboutToShow', 'i', [node])
    if (reply instanceof Error) {
      failed_nodes.add(node)
      return false
    }
    return true
  }

  const about_to_show_group = async (ids = []) => {
    const list = (Array.isArray(ids) ? ids : []).map((id) => Math.trunc(Number(id) || 0))
    const reply = await invoke('AboutToShowGroup', 'ai', [list])
    return reply instanceof Error ? reply : reply
  }

  const group_properties = async (ids = [], propertyNames = []) => {
    const list = (Array.isArray(ids) ? ids : []).map((id) => Math.trunc(Number(id) || 0))
    const names = (Array.isArray(propertyNames) ? propertyNames : []).map(String)
    const reply = await invoke('GetGroupProperties', 'aias', [list, names])
    return reply instanceof Error ? reply : reply
  }

  const properties = async () => {
    if (menu_properties !== null) return menu_properties
    let reply = await bus.call({
      destination: service,
      path,
      interface: PROPERTIES_IFACE,
      member: 'GetAll',
      signature: 's',
      body: [MENU_IFACE],
    }).catch(the_error)
    if (reply instanceof Error && typeof bus.get_all_properties === 'function') {
      reply = await Promise.resolve()
        .then(() => bus.get_all_properties({ destination: service, path, interface: MENU_IFACE }))
        .catch(the_error)
    }
    if (reply instanceof Error) return reply
    const raw = Array.isArray(reply) ? reply[0] : reply
    menu_properties = properties_of(raw)
    menu_theme_path = menu_properties.IconThemePath
    return menu_properties
  }

  const parse_layout = (layout, revision) => {
    const key = `${path}|${revision}`
    const cached = revisions.get(key)
    if (cached !== undefined) return cached
    const parsed = parse_tree(layout)
    revisions.set(key, parsed)
    while (revisions.size > MAX_REVISIONS) {
      const oldest = revisions.keys().next().value
      revisions.delete(oldest)
    }
    return parsed
  }

  const fetch_layout = async () => {
    const mine = ++seq
    const reply = await invoke('GetLayout', 'uias', [ROOT_ID, INFINITE_DEPTH, []])
    if (reply instanceof Error) return reply
    if (mine !== seq) return new Error('sni: stale menu layout reply')
    const layout = layout_of(reply)
    if (layout === null) return new Error('sni: malformed GetLayout reply')
    const revision = Number(reply[0]) || 0
    last_revision = revision
    tree = parse_layout(layout, revision)
    if (pending_updates.length > 0) {
      for (const update of pending_updates.splice(0)) apply_props_update(tree, update.updated, update.removed)
    }
    dirty = false
    return { revision, tree }
  }

  const options = () => ({
    resolver: resolver ?? icon_resolver,
    target,
    scale,
    theme,
    color,
    theme_path,
    menu_theme_path,
  })

  const model = async (header = {}) => {
    if (!root_primed) await prime_root()
    const fetched = await fetch_layout()
    if (fetched instanceof Error) return fetched
    const icons = await resolve_menu_icons(fetched.tree, options())
    return tree_model(fetched.tree, header, { icons, target })
  }

  const event_for = async (id, kind) => {
    const reply = await invoke('Event', 'isvu', [id, kind, CLICK_DATA, now() >>> 0])
    return reply instanceof Error ? reply : true
  }

  const select = async (action) => {
    const parsed = parse_action(action)
    if (parsed === null) return new Error(`sni: unknown menu action ${text_of(action)}`)
    if (parsed.event === 'opened') {
      await about_to_show(parsed.id)
      return event_for(parsed.id, 'opened')
    }
    if (parsed.event === 'closed') return event_for(parsed.id, 'closed')
    return event_for(parsed.id, 'clicked')
  }

  const notify = (info) => {
    for (const listener of [...listeners]) {
      Promise.resolve().then(() => listener(info)).catch(noop)
    }
  }

  const on_layout_updated = (message) => {
    const revision = Math.trunc(Number(message.body?.[0]))
    if (!Number.isFinite(revision)) return null
    if (last_revision !== null && revision < last_revision) return null
    last_revision = revision
    dirty = true
    notify({ type: 'layout', revision, parent: Math.trunc(Number(message.body?.[1]) || 0) })
    return null
  }

  const on_props_updated = (message) => {
    const updated = message.body?.[0]
    const removed = message.body?.[1]
    pending_updates.push({ updated, removed })
    if (tree !== null) {
      apply_props_update(tree, updated, removed)
      pending_updates.pop()
    }
    dirty = true
    notify({ type: 'properties', updated, removed })
    return null
  }

  const unsubscribe = []
  const listen = (member, handler) => {
    const off = bus.on({ type: 'signal', path, interface: MENU_IFACE, member }, handler)
    if (typeof off === 'function') unsubscribe.push(off)
  }
  listen('LayoutUpdated', on_layout_updated)
  listen('ItemsPropertiesUpdated', on_props_updated)

  const stop = () => {
    if (stopped) return
    stopped = true
    for (const off of unsubscribe.splice(0)) off()
    listeners.clear()
  }

  const current_revision = () => last_revision
  const current_tree = () => tree
  const dirty_now = () => dirty

  return Object.freeze({
    path,
    model,
    select,
    open: (id) => select(`${OPEN_PREFIX}${Math.trunc(Number(id) || 0)}`),
    close_node: (id) => select(`${CLOSE_PREFIX}${Math.trunc(Number(id) || 0)}`),
    click: (id) => select(`${ACTION_PREFIX}${Math.trunc(Number(id) || 0)}`),
    about_to_show,
    about_to_show_group,
    group_properties,
    properties,
    revision: current_revision,
    tree: current_tree,
    dirty: dirty_now,
    refresh: fetch_layout,
    on_change(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    stop,
  })
}

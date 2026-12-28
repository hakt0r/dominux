// menu-tree — the pure half of com.canonical.dbusmenu. It parses the recursive
// `(ia{sv}av)` layout, exposes node property helpers and maps a tree onto the
// tray kit's menu model. No bus, no clock, no rendering.

import { item, menu } from '../provider.js'
import { decode_icon } from '../../icon/scale.js'
import { icon_data_uri } from '../../icon/uri.js'
import { prop_value, text_of } from './props.js'

export const ACTION_PREFIX = 'menu:'
export const OPEN_PREFIX = 'menu-open:'
export const CLOSE_PREFIX = 'menu-close:'
export const ROOT_ID = 0
export const INFINITE_DEPTH = -1

const ROW_GLYPHS = Object.freeze({ action: '󰅂', toggle: '󰄬', radio: '󰄯' })
const DEFAULT_TARGET = 22
const MAX_DEPTH = 16
const MAX_NODES = 4096
const DISPOSITION_TONES = Object.freeze({
  normal: 'text',
  informative: 'accent',
  warning: 'warn',
  alert: 'bad',
})
const EMPTY_ICONS = new Map()

const variant_value = (entry) =>
  entry !== null && typeof entry === 'object' && !Array.isArray(entry) && 'value' in entry ? entry.value : entry

const children_of_node = (node) => {
  if (!Array.isArray(node)) return []
  const raw = node[2]
  if (!Array.isArray(raw)) return []
  return raw.map(variant_value).filter(Array.isArray)
}

export const parse_tree = (layout) => {
  let count = 0
  const parse = (node, depth) => {
    const id = Array.isArray(node) ? Math.trunc(Number(node[0]) || 0) : ROOT_ID
    const props = Array.isArray(node) && node[1] !== null && node[1] !== undefined ? node[1] : new Map()
    count += 1
    const children = depth >= MAX_DEPTH || count >= MAX_NODES
      ? []
      : children_of_node(node).map((child) => parse(child, depth + 1))
    return { id, props, children }
  }
  return parse(layout, 0)
}

export const walk_tree = (node, visit) => {
  if (node === null || node === undefined) return
  visit(node)
  for (const child of node.children ?? []) walk_tree(child, visit)
}

export const find_node = (node, id) => {
  if (node === null || node === undefined) return null
  if (node.id === id) return node
  for (const child of node.children ?? []) {
    const found = find_node(child, id)
    if (found !== null) return found
  }
  return null
}

export const decode_mnemonic = (raw) => {
  const chars = [...String(raw ?? '')]
  let label = ''
  let mnemonic = ''
  for (let index = 0; index < chars.length; index += 1) {
    const character = chars[index]
    if (character !== '_') {
      label += character
      continue
    }
    const next = chars[index + 1]
    if (next === '_') {
      label += '_'
      index += 1
      continue
    }
    if (next !== undefined) {
      if (mnemonic === '') mnemonic = next
      label += next
      index += 1
      continue
    }
    label += '_'
  }
  return { label, mnemonic }
}

const is_visible = (node) => prop_value(node.props, 'visible') !== false
const is_submenu = (node) => text_of(prop_value(node.props, 'children-display')) === 'submenu' || node.children.length > 0
const is_separator = (node) => text_of(prop_value(node.props, 'type')) === 'separator'

const toggle_kind = (node) => {
  const type = text_of(prop_value(node.props, 'toggle-type'))
  if (type === 'radio') return 'radio'
  return type === '' ? 'action' : 'toggle'
}

const is_checked = (node) => Number(prop_value(node.props, 'toggle-state')) === 1

const shortcut_of = (node) => {
  const raw = prop_value(node.props, 'shortcut')
  if (Array.isArray(raw)) return raw.map((entry) => text_of(variant_value(entry))).filter((entry) => entry !== '').join(' ')
  return text_of(raw)
}

const tone_of = (node) => {
  const disposition = text_of(prop_value(node.props, 'disposition'))
  return DISPOSITION_TONES[disposition] ?? 'text'
}

const has_icon_data = (value) => {
  if (!Array.isArray(value)) return false
  if (value.length >= 3 && typeof value[0] === 'number') return true
  return value.length > 0
}

const icon_from_data = (value, target) => {
  if (!Array.isArray(value) || value.length === 0) return null
  if (value.length >= 3 && typeof value[0] === 'number') return decode_icon([value], target)
  return decode_icon(value, target)
}

const icon_uri_of = (node, options) => {
  const props = node.props
  const data = prop_value(props, 'icon-data')
  if (has_icon_data(data)) {
    const icon = icon_from_data(data, options.target)
    if (icon !== null) {
      const uri = icon_data_uri(icon, 'png')
      if (uri !== null && uri !== undefined) return uri
    }
  }
  const resolved = options.icons instanceof Map ? options.icons.get(node.id) : undefined
  return typeof resolved === 'string' ? resolved : ''
}

const row_of = (node, options) => {
  if (is_separator(node)) return item({ kind: 'label', label: '' })
  const props = node.props
  const kind = toggle_kind(node)
  const decoded = decode_mnemonic(text_of(prop_value(props, 'label')))
  const mnemonic = text_of(prop_value(props, 'mnemonic')) || decoded.mnemonic
  const image = icon_uri_of(node, options)
  const icon_name = text_of(prop_value(props, 'icon-name'))
  const icon_data = prop_value(props, 'icon-data')
  const has_icon = image !== '' || icon_name !== '' || has_icon_data(icon_data)
  const accessible = text_of(prop_value(props, 'accessible-desc'))
  const submenu = is_submenu(node)
  const row = {
    kind,
    action: `${ACTION_PREFIX}${node.id}`,
    label: decoded.label,
    detail: accessible,
    icon: has_icon ? ROW_GLYPHS[kind] : '',
    trailing: shortcut_of(node),
    tone: tone_of(node),
    checked: kind === 'action' ? null : is_checked(node),
    disabled: prop_value(props, 'enabled') === false,
  }
  if (image !== '') row.image = image
  if (mnemonic !== '') row.mnemonic = mnemonic
  if (accessible !== '') row.accessible = accessible
  if (submenu) row.submenu = sections_of(node, options)
  return item(row)
}

const visible_children = (node) => (node.children ?? []).filter(is_visible)

const rows_of = (node, options) => visible_children(node).map((child) => row_of(child, options))

export const sections_of = (node, options = {}) => {
  const settings = { icons: EMPTY_ICONS, target: DEFAULT_TARGET, ...options }
  const sections = []
  let pending = []
  const flush = () => {
    if (pending.length === 0) return
    sections.push({ title: '', items: pending })
    pending = []
  }
  for (const child of visible_children(node)) {
    if (!is_submenu(child)) {
      pending.push(row_of(child, settings))
      continue
    }
    flush()
    const title = decode_mnemonic(text_of(prop_value(child.props, 'label'))).label
    sections.push({ title, items: rows_of(child, settings) })
  }
  flush()
  return sections.map((entry) => Object.freeze({ title: text_of(entry.title), items: Object.freeze(entry.items) }))
}

export const to_menu_model = (root, header = {}, options = {}) => {
  const node = Array.isArray(root) ? parse_tree(root) : root
  const settings = { icons: EMPTY_ICONS, target: DEFAULT_TARGET, ...options }
  return menu({
    title: header.title ?? '',
    subtitle: header.subtitle ?? '',
    icon: header.icon ?? '',
    footer: header.footer ?? '',
    width: header.width,
    sections: sections_of(node, settings),
  })
}

const merge_into_props = (props, update) => {
  const entries = update instanceof Map ? [...update.entries()] : Object.entries(update ?? {})
  if (props instanceof Map) {
    const next = new Map(props)
    for (const [key, value] of entries) next.set(key, value)
    return next
  }
  const next = { ...(props ?? {}) }
  for (const [key, value] of entries) next[key] = value
  return next
}

const remove_from_props = (props, names) => {
  if (props instanceof Map) {
    const next = new Map(props)
    for (const name of names) next.delete(name)
    return next
  }
  const next = { ...(props ?? {}) }
  for (const name of names) delete next[name]
  return next
}

const entries_of_pairs = (value) => {
  if (value instanceof Map) return [...value.entries()]
  if (!Array.isArray(value)) return []
  return value.map((entry) => {
    if (Array.isArray(entry)) return [Number(entry[0]), entry[1]]
    if (entry !== null && typeof entry === 'object' && 'id' in entry) return [Number(entry.id), entry.props]
    return null
  }).filter((entry) => entry !== null)
}

export const apply_props_update = (tree, updated, removed) => {
  const changed = new Set()
  for (const [rawId, props] of entries_of_pairs(updated)) {
    const node = find_node(tree, Math.trunc(Number(rawId) || 0))
    if (node === null) continue
    node.props = merge_into_props(node.props, props)
    changed.add(node.id)
  }
  for (const [rawId, rawNames] of entries_of_pairs(removed)) {
    const node = find_node(tree, Math.trunc(Number(rawId) || 0))
    if (node === null) continue
    const names = Array.isArray(rawNames) ? rawNames : [rawNames]
    node.props = remove_from_props(node.props, names.map((name) => String(name)))
    changed.add(node.id)
  }
  return changed
}

export const icon_nodes = (tree) => {
  const nodes = []
  walk_tree(tree, (node) => {
    if (text_of(prop_value(node.props, 'icon-name')) !== '') nodes.push(node)
  })
  return nodes
}

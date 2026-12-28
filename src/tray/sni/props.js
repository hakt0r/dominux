// props — the pure half of StatusNotifierItem: unwrapping D-Bus variants,
// merging GetAll results into the previous record and parsing every property
// the spec lists. No bus, no decoder, no clock.

const STATUSES = Object.freeze(['Active', 'Passive', 'NeedsAttention'])
const PASSIVE = 'Passive'

export const text_of = (value) => String(value ?? '').trim()

export const unwrap = (value) => {
  if (value instanceof Map && value.has('value')) return value.get('value')
  if (value !== null && typeof value === 'object' && !Array.isArray(value) && 'value' in value) return value.value
  return value
}

export const prop_value = (props, name) => {
  if (props instanceof Map) return unwrap(props.get(name))
  if (props !== null && typeof props === 'object') return unwrap(props[name])
  return undefined
}

export const has_prop = (props, name) => {
  if (props instanceof Map) return props.has(name)
  if (props !== null && typeof props === 'object') return Object.prototype.hasOwnProperty.call(props, name)
  return false
}

export const status_of = (value) => (STATUSES.includes(text_of(value)) ? text_of(value) : PASSIVE)

const integer_of = (value) => {
  const parsed = Number(unwrap(value))
  return Number.isFinite(parsed) ? Math.trunc(parsed) : 0
}

const pixmaps_of = (value) => (Array.isArray(value) ? value : [])

export const parse_tooltip = (value) => {
  if (!Array.isArray(value)) return null
  const [icon_name, icon_pixmaps, title, description] = value
  return Object.freeze({
    icon_name: text_of(icon_name),
    icon_pixmaps: pixmaps_of(icon_pixmaps),
    title: text_of(title),
    description: text_of(description),
  })
}

export const initial_item_state = (service) => ({
  iface: '',
  service,
  category: '',
  id: '',
  title: '',
  status: PASSIVE,
  window_id: 0,
  icon_name: '',
  icon_theme_path: '',
  icon_pixmaps: [],
  overlay_icon_name: '',
  overlay_icon_pixmaps: [],
  attention_icon_name: '',
  attention_icon_pixmaps: [],
  attention_movie_name: '',
  tooltip: Object.freeze({ icon_name: '', icon_pixmaps: [], title: '', description: '' }),
  menu: '',
  item_is_menu: false,
  x_ayatana_label: '',
  ordering_index: 0,
})

const TEXT_KEYS = Object.freeze([
  ['Category', 'category'],
  ['Id', 'id'],
  ['Title', 'title'],
  ['IconName', 'icon_name'],
  ['IconThemePath', 'icon_theme_path'],
  ['OverlayIconName', 'overlay_icon_name'],
  ['AttentionIconName', 'attention_icon_name'],
  ['AttentionMovieName', 'attention_movie_name'],
  ['Menu', 'menu'],
  ['XAyatanaLabel', 'x_ayatana_label'],
])

const PIXMAP_KEYS = Object.freeze([
  ['IconPixmap', 'icon_pixmaps'],
  ['OverlayIconPixmap', 'overlay_icon_pixmaps'],
  ['AttentionIconPixmap', 'attention_icon_pixmaps'],
])

export const merge_item_props = (state, props) => {
  const next = { ...state }
  for (const [name, key] of TEXT_KEYS) {
    if (!has_prop(props, name)) continue
    next[key] = text_of(prop_value(props, name))
  }
  for (const [name, key] of PIXMAP_KEYS) {
    if (!has_prop(props, name)) continue
    next[key] = pixmaps_of(prop_value(props, name))
  }
  if (has_prop(props, 'Status')) next.status = status_of(prop_value(props, 'Status'))
  if (has_prop(props, 'WindowId')) next.window_id = integer_of(prop_value(props, 'WindowId'))
  if (has_prop(props, 'ItemIsMenu')) next.item_is_menu = prop_value(props, 'ItemIsMenu') === true
  if (has_prop(props, 'ToolTip')) {
    const parsed = parse_tooltip(prop_value(props, 'ToolTip'))
    if (parsed !== null) next.tooltip = parsed
  }
  if (has_prop(props, 'XAyatanaOrderingIndex')) {
    next.ordering_index = integer_of(prop_value(props, 'XAyatanaOrderingIndex'))
  } else if (has_prop(props, 'OrderingIndex')) {
    next.ordering_index = integer_of(prop_value(props, 'OrderingIndex'))
  }
  return next
}

export const ITEM_SIGNALS = Object.freeze([
  'NewIcon',
  'NewTitle',
  'NewStatus',
  'NewToolTip',
  'NewAttentionIcon',
  'NewOverlayIcon',
  'NewMenu',
  'NewIconThemePath',
])

export const force_of_signal = (signal) => {
  if (signal === 'NewIcon') return Object.freeze({ base: true, attention: false, overlay: false, tooltip: false })
  if (signal === 'NewAttentionIcon') return Object.freeze({ base: false, attention: true, overlay: false, tooltip: false })
  if (signal === 'NewOverlayIcon') return Object.freeze({ base: false, attention: false, overlay: true, tooltip: false })
  if (signal === 'NewToolTip') return Object.freeze({ base: false, attention: false, overlay: false, tooltip: true })
  if (signal === 'NewIconThemePath') {
    return Object.freeze({ base: true, attention: true, overlay: true, tooltip: true })
  }
  return Object.freeze({ base: false, attention: false, overlay: false, tooltip: false })
}

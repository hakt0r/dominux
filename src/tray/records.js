// records — the pure conversion of watcher/notification records into the
// immutable shapes the bar renders, shared by the embedded and service
// backends so both sides hash icons identically.

export const FALLBACK_GLYPH = '󰐃'
export const STATUS_TONES = Object.freeze({ Active: 'text', NeedsAttention: 'warn', Passive: 'dim' })
export const EMPTY_NOTIFY = Object.freeze({ count: 0, unread: 0, seq: 0, latest: null, centreOpen: false })

const fnv = (hash, byte) => {
  const mixed = hash ^ byte
  return Math.imul(mixed, 16777619) >>> 0
}

export const icon_hash = (icon) => {
  if (icon === null || icon === undefined || !(icon.width > 0) || !(icon.height > 0)) return '0'
  let hash = 2166136261
  for (const value of [icon.width & 0xff, (icon.width >>> 8) & 0xff, icon.height & 0xff, (icon.height >>> 8) & 0xff]) {
    hash = fnv(hash, value)
  }
  const rgba = icon.rgba ?? []
  for (let at = 0; at < rgba.length; at += 1) hash = fnv(hash, rgba[at])
  return hash.toString(16).padStart(8, '0')
}

export const rgba_descriptor = (icon) => {
  if (icon === null || icon === undefined) return null
  if (icon.width > 0 && icon.height > 0 && icon.rgba !== null && icon.rgba !== undefined) {
    return Object.freeze({ kind: 'rgba', hash: icon_hash(icon), width: icon.width, height: icon.height })
  }
  return null
}

export const icon_of = (record) => {
  const descriptor = rgba_descriptor(record.icon)
  if (descriptor !== null) return descriptor
  return Object.freeze({ kind: 'glyph', glyph: String(record.glyph ?? '') || FALLBACK_GLYPH })
}

export const tooltip_of = (record) => {
  const raw = record.tooltip
  if (raw !== null && raw !== undefined && typeof raw === 'object') {
    return Object.freeze({
      title: String(raw.title ?? record.title ?? ''),
      description: String(raw.description ?? ''),
      icon: rgba_descriptor(raw.icon),
    })
  }
  return Object.freeze({ title: String(record.title ?? ''), description: String(raw ?? ''), icon: null })
}

export const item_record = (record) => Object.freeze({
  key: String(record.key ?? ''),
  id: String(record.id ?? record.key ?? ''),
  title: String(record.title ?? ''),
  status: String(record.status ?? 'Passive'),
  tone: STATUS_TONES[record.status] ?? 'text',
  glyph: String(record.glyph ?? ''),
  icon: icon_of(record),
  tooltip: tooltip_of(record),
  attention: rgba_descriptor(record.attention),
  overlay: rgba_descriptor(record.overlay),
  itemIsMenu: record.item_is_menu === true || record.itemIsMenu === true,
  menuAvailable: record.menu_available ?? record.menuAvailable ?? false,
  orderingIndex: Math.trunc(Number(record.ordering_index ?? record.orderingIndex ?? 0) || 0),
  category: String(record.category ?? ''),
  windowId: Math.trunc(Number(record.window_id ?? record.windowId ?? 0) || 0),
  iconThemePath: String(record.icon_theme_path ?? record.iconThemePath ?? ''),
  xAyatanaLabel: String(record.x_ayatana_label ?? record.xAyatanaLabel ?? ''),
})

export const icon_sources = (record) => {
  const raw = record.tooltip
  const tooltip_icon = raw !== null && raw !== undefined && typeof raw === 'object' ? raw.icon : null
  return [record.icon, record.attention, record.overlay, tooltip_icon]
}

export const notify_of = (notifications) => {
  if (notifications === null || notifications === undefined) return EMPTY_NOTIFY
  const summary = typeof notifications.summary === 'function' ? notifications.summary() : null
  const source = summary !== null && summary !== undefined && typeof summary === 'object' ? summary : {}
  return Object.freeze({
    count: Math.max(0, Math.trunc(Number(source.count ?? 0) || 0)),
    unread: Math.max(0, Math.trunc(Number(source.unread ?? 0) || 0)),
    seq: source.seq ?? 0,
    latest: source.latest ?? null,
    centreOpen: notifications.centre_open === true || source.centreOpen === true,
  })
}

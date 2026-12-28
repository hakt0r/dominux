// tray — the bar's backend selection and the small adapters that expose a
// service-mode backend to the same panel/host code that drives an embedded
// watcher and notifications service.

const FALLBACK_GLYPH = '󰐃'
export const TRAY_MODES = Object.freeze(['embedded', 'service'])

const text_of = (value) => String(value ?? '').trim()

const tooltip_text = (raw) => {
  if (typeof raw === 'string') return raw
  if (raw !== null && raw !== undefined && typeof raw === 'object') {
    return [raw.title, raw.description]
      .filter((part) => part !== undefined && part !== null && String(part) !== '')
      .map(String)
      .join(' · ')
  }
  return ''
}

const materialize = (descriptor, lookup) => {
  if (descriptor === null || descriptor === undefined || descriptor.kind !== 'rgba') return null
  const found = typeof lookup === 'function' ? lookup(descriptor.hash) : null
  if (found === null || found === undefined || !found.rgba) return null
  return Object.freeze({ width: found.width, height: found.height, rgba: found.rgba })
}

export const backend_icons_of = (items, lookup) =>
  (Array.isArray(items) ? items : []).map((item) => {
    const icon = materialize(item.icon, lookup)
    const glyph = item.icon?.kind === 'glyph'
      ? String(item.icon.glyph ?? '') || FALLBACK_GLYPH
      : String(item.glyph ?? '') || FALLBACK_GLYPH
    return {
      key: String(item.key ?? ''),
      icon,
      glyph,
      tone: String(item.tone ?? 'text'),
      title: String(item.title ?? ''),
      tooltip: tooltip_text(item.tooltip),
      attention: materialize(item.attention, lookup),
      overlay: materialize(item.overlay, lookup),
    }
  })

export const tray_mode_of = ({ config = {}, env = null } = {}) => {
  const read = (key) => (typeof env === 'function' ? env(key) : env?.[key] ?? null)
  const embedded = read('DOMINUX_TRAY_EMBEDDED')
  if (embedded === '1') return 'embedded'
  const explicit = text_of(read('DOMINUX_TRAY_MODE')) || text_of(config.tray_mode)
  if (explicit === 'embedded' || explicit === 'service') return explicit
  if (embedded === '0') return 'service'
  const sni = read('DOMINUX_SNI_CONTROL')
  const notify = read('DOMINUX_NOTIFY_CONTROL')
  if (text_of(sni) !== '' || text_of(notify) !== '') return 'service'
  return 'embedded'
}

export const create_backend_watcher = (backend) => {
  const menu_for = async (key) => {
    const current = backend.menus()
    if (current !== null && backend.menu_key() === String(key) && backend.menu_dirty(key) !== true) return current
    return backend.command({ type: 'menu_open', key: String(key) })
  }
  return Object.freeze({
    items: () => backend.items(),
    record: (key) => backend.record(key),
    pump: () => backend.poll(),
    menu_for,
    menu_dirty: (key) => backend.menu_dirty(key),
    menu_revision: (key) => backend.menu_revisions().get(String(key)) ?? null,
    select: (key, action) => backend.command({ type: 'menu_action', key, action }),
    menu_about_to_show: (key, node) => backend.command({ type: 'menu_about_to_show', key, nodeId: node }),
    activate: (key, x, y) => backend.command({ type: 'icon_activate', key, rootX: x, rootY: y }),
    secondary: (key, x, y) => backend.command({ type: 'icon_secondary', key, rootX: x, rootY: y }),
    context: (key, x, y) => backend.command({ type: 'icon_context', key, rootX: x, rootY: y }),
    scroll: (key, delta, orientation) => backend.command({ type: 'icon_scroll', key, delta, orientation }),
  })
}

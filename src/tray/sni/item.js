// item — one org.kde.StatusNotifierItem. It owns every property the bar needs
// (title, status, base/overlay/attention icons, tooltip, menu path) and
// forwards clicks, wheel and context-menu requests to the owning service.
// Errors are values: a dead item reports false and keeps its last state.

import { compose_status_icon } from '../../icon/composite.js'
import { decode_icon, FALLBACK_GLYPH, TARGET_SIZE, target_size } from './icon.js'
import { create_menu_client } from './menu.js'
import {
  force_of_signal,
  initial_item_state,
  merge_item_props,
  text_of,
} from './props.js'

export const ITEM_IFACES = Object.freeze(['org.kde.StatusNotifierItem', 'org.freedesktop.StatusNotifierItem'])
export const ITEM_PATH = '/StatusNotifierItem'

const the_error = (error) => error
const the_null = () => null
const BYTES_PER_PIXEL = 4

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

const valid_icon = (icon) =>
  icon !== null && icon !== undefined && typeof icon === 'object' &&
  Number.isInteger(icon.width) && Number.isInteger(icon.height) &&
  icon.width > 0 && icon.height > 0 &&
  icon.rgba !== null && icon.rgba !== undefined &&
  icon.rgba.length >= icon.width * icon.height * BYTES_PER_PIXEL

const plain_icon = (icon) => {
  if (!valid_icon(icon)) return null
  const rgba = icon.rgba instanceof Uint8Array ? icon.rgba : Uint8Array.from(icon.rgba)
  return { width: icon.width, height: icon.height, rgba }
}

const byte_view = (raw) => {
  if (raw instanceof Uint8Array) return raw
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw)
  if (ArrayBuffer.isView(raw)) return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
  return null
}

const checksum = (raw) => {
  const view = byte_view(raw)
  if (view === null) return `n${Array.isArray(raw) ? raw.length : 0}`
  let hash = 2166136261
  for (let at = 0; at < view.length; at += 1) {
    hash = Math.imul(hash ^ view[at], 16777619) >>> 0
  }
  return `${view.length}:${hash}`
}

const pixmap_key = (label, pixmaps, target) => {
  if (!Array.isArray(pixmaps) || pixmaps.length === 0) return null
  const parts = pixmaps.map((pixmap) => {
    if (!Array.isArray(pixmap)) return '?'
    return `${pixmap[0]}x${pixmap[1]}:${checksum(pixmap[2])}`
  })
  return `${label}:pixmaps:${target}:${parts.join(',')}`
}

const name_key = (label, name, state, options) => {
  if (name === '') return null
  return `${label}:name:${name}|${state.icon_theme_path}|${options.target}|${options.scale}|${options.theme}|${options.color}`
}

const has_source = (source) => source.pixmaps.length > 0 || source.name !== ''

const source_of = (pixmaps, name, state) => ({ pixmaps, name, theme_path: state.icon_theme_path })

const resolve_source = async (source, cache, options, force) => {
  if (!has_source(source)) {
    cache.key = null
    cache.icon = null
    return null
  }
  const pixmap = pixmap_key('icon', source.pixmaps, options.target)
  if (pixmap !== null && !force) {
    if (cache.key === pixmap) return cache.icon
    const icon = plain_icon(decode_icon(source.pixmaps, options.target))
    if (icon !== null) {
      cache.key = pixmap
      cache.icon = icon
      return icon
    }
  }
  if (pixmap !== null) {
    const icon = plain_icon(decode_icon(source.pixmaps, options.target))
    if (icon !== null) {
      cache.key = pixmap
      cache.icon = icon
      return icon
    }
  }
  if (source.name === '' || options.resolver === null) {
    cache.key = null
    cache.icon = null
    return null
  }
  const key = name_key('icon', source.name, { icon_theme_path: source.theme_path }, options)
  if (!force && cache.key === key) return cache.icon
  const found = await Promise.resolve()
    .then(() => options.resolver.resolve(source.name, {
      theme: options.theme,
      themePath: source.theme_path,
      target: options.target,
      scale: options.scale,
      color: options.color,
    }))
    .catch(the_null)
  cache.key = key
  cache.icon = plain_icon(found)
  return cache.icon
}

const options_of = ({
  target,
  milli = 1000,
  height = null,
  scale = null,
  theme = 'hicolor',
  color = '#ffffff',
  resolver = null,
} = {}) => {
  const resolved_target = Number(target) > 0
    ? Number(target)
    : height !== null && height !== undefined
      ? target_size({ height, milli })
      : TARGET_SIZE
  const resolved_scale = Number(scale) > 0
    ? Number(scale)
    : Number(milli) > 0 ? Number(milli) / 1000 : 1
  return {
    target: resolved_target,
    scale: resolved_scale,
    theme: text_of(theme) || 'hicolor',
    color: color ?? '#ffffff',
    resolver: resolver !== null && resolver !== undefined && typeof resolver.resolve === 'function' ? resolver : null,
  }
}

const record_of = (state, key, icons) => {
  const icon = compose_status_icon({
    icon: icons.base,
    attention: icons.attention,
    overlay: icons.overlay,
    status: state.status,
  })
  const tooltip_icon = icons.tooltip
  const tooltip = Object.freeze({
    title: state.tooltip.title || state.title || state.id || state.service,
    description: state.tooltip.description,
    icon: tooltip_icon,
    icon_name: state.tooltip.icon_name,
  })
  return Object.freeze({
    id: state.id === '' ? key : state.id,
    key,
    title: state.title || state.id || state.service,
    status: state.status,
    icon,
    glyph: icon === null ? FALLBACK_GLYPH : '',
    item_is_menu: state.item_is_menu,
    menu_available: state.menu !== '' && state.menu !== '/',
    tooltip,
    tooltip_text: [tooltip.title, tooltip.description].filter((part) => part !== '').join(' · '),
    category: state.category,
    ordering_index: state.ordering_index,
    window_id: state.window_id,
    icon_name: state.icon_name,
    icon_theme_path: state.icon_theme_path,
    attention: icons.attention,
    overlay: icons.overlay,
    attention_movie_name: state.attention_movie_name,
    x_ayatana_label: state.x_ayatana_label,
  })
}

export const create_item = ({
  bus,
  service,
  path = ITEM_PATH,
  now = Date.now,
  target = undefined,
  milli = 1000,
  height = null,
  scale = null,
  theme = undefined,
  icon_theme = undefined,
  color = undefined,
  icon_color = undefined,
  resolver = null,
  icon_resolver = null,
  theme_resolver = null,
}) => {
  const key = `${service}:${path}`
  const options = options_of({
    target,
    milli,
    height,
    scale,
    theme: icon_theme ?? theme ?? 'hicolor',
    color: icon_color ?? color ?? '#ffffff',
    resolver: resolver ?? icon_resolver ?? theme_resolver,
  })
  let state = { ...initial_item_state(service), iface: ITEM_IFACES[0] }
  const caches = {
    base: { key: null, icon: null },
    attention: { key: null, icon: null },
    overlay: { key: null, icon: null },
    tooltip: { key: null, icon: null },
  }
  let icons = { base: null, attention: null, overlay: null, tooltip: null }
  let client = null
  let client_path = ''

  const resolve_all = async (force = {}) => {
    const [base, attention, overlay, tooltip] = await Promise.all([
      resolve_source(source_of(state.icon_pixmaps, state.icon_name, state), caches.base, options, force.base === true),
      resolve_source(
        source_of(state.attention_icon_pixmaps, state.attention_icon_name, state),
        caches.attention,
        options,
        force.attention === true,
      ),
      resolve_source(
        source_of(state.overlay_icon_pixmaps, state.overlay_icon_name, state),
        caches.overlay,
        options,
        force.overlay === true,
      ),
      resolve_source(
        source_of(state.tooltip.icon_pixmaps, state.tooltip.icon_name, state),
        caches.tooltip,
        options,
        force.tooltip === true,
      ),
    ])
    return { base, attention, overlay, tooltip }
  }

  const refresh = async (signal = '') => {
    const found = await read_props(bus, service, path)
    if (found instanceof Error) return found
    state = { ...merge_item_props({ ...state, service }, found.props), iface: found.iface }
    icons = await resolve_all(force_of_signal(signal))
    ensure_client()
    return true
  }

  const invoke_click = async (member, x, y) => {
    const body = [Math.trunc(Number(x) || 0), Math.trunc(Number(y) || 0)]
    const reply = await bus
      .call({ destination: service, path, interface: state.iface, member, signature: 'ii', body })
      .catch(the_error)
    return reply instanceof Error ? reply : true
  }

  const invoke_scroll = async (delta, orientation) => {
    const direction = orientation === 'horizontal' ? 'horizontal' : 'vertical'
    const body = [Math.trunc(Number(delta) || 0), direction]
    const reply = await bus
      .call({ destination: service, path, interface: state.iface, member: 'Scroll', signature: 'is', body })
      .catch(the_error)
    return reply instanceof Error ? reply : true
  }

  const has_menu = () => state.menu !== '' && state.menu !== '/'

  const stop_client = () => {
    if (client !== null && typeof client.stop === 'function') client.stop()
    client = null
    client_path = ''
  }

  const ensure_client = () => {
    if (has_menu() && (client === null || client_path !== state.menu)) {
      stop_client()
      client_path = state.menu
      client = create_menu_client({
        bus,
        service,
        path: state.menu,
        now,
        resolver: options.resolver,
        target: options.target,
        scale: options.scale,
        theme: options.theme,
        color: options.color,
      })
    }
    return client
  }

  const require_menu = () => {
    if (!has_menu()) return new Error(`sni: ${key} has no menu`)
    return ensure_client()
  }

  const client_call = async (method, ...args) => {
    const active = require_menu()
    if (active instanceof Error) return active
    if (typeof active[method] !== 'function') return new Error(`sni: menu ${method} unavailable`)
    return active[method](...args)
  }

  const menu = async () => {
    const active = require_menu()
    if (active instanceof Error) return active
    return active.model({ title: state.title || state.id || state.service, icon: FALLBACK_GLYPH })
  }

  return Object.freeze({
    key,
    service,
    path,
    refresh,
    stop() {
      stop_client()
    },
    activate: (x, y) => invoke_click('Activate', x, y),
    secondary: (x, y) => invoke_click('SecondaryActivate', x, y),
    context: (x, y) => invoke_click('ContextMenu', x, y),
    scroll: (delta, orientation) => invoke_scroll(delta, orientation),
    menu,
    select: async (action) => {
      const active = require_menu()
      if (active instanceof Error) return active
      return active.select(action)
    },
    about_to_show: (id) => client_call('about_to_show', id),
    about_to_show_group: (ids) => client_call('about_to_show_group', ids),
    group_properties: (ids, names) => client_call('group_properties', ids, names),
    menu_properties: () => client_call('properties'),
    menu_revision: () => (client === null ? null : client.revision()),
    menu_dirty: () => (client === null ? false : client.dirty()),
    open_node: (id) => client_call('open', id),
    close_node: (id) => client_call('close_node', id),
    record: () => record_of(state, key, icons),
    get menu_path() {
      return state.menu
    },
  })
}

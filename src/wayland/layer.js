// layer — config-gated zwlr_layer_shell_v1 mapped to override-redirect X
// windows with dock/desktop types and panel struts.

import { env } from 'rt:io'
import { notify_configure, notify_map, notify_property, notify_unmap } from 'rt:x11/server/events.js'
import { change_property, delete_property } from 'rt:x11/server/properties.js'
import { set_shape } from 'rt:x11/server/shapes.js'
import { lower_window, map_one, raise_window, unmap_one } from 'rt:x11/server/windows.js'
import { notify_mapped } from '../server/drawables.js'
import { EVENT_TYPES, LAYER_ANCHORS, LAYER_KEYBOARD, LAYER_NAMES } from './events.js'
import { head_outputs } from './outputs.js'
import { create_window_for, destroy_entry_window } from './window.js'

const WINDOW_TYPES = Object.freeze([
  '_NET_WM_WINDOW_TYPE_DESKTOP',
  '_NET_WM_WINDOW_TYPE_DOCK',
  '_NET_WM_WINDOW_TYPE_DOCK',
  '_NET_WM_WINDOW_TYPE_NOTIFICATION',
])
const STRUT_PARTIAL_BYTES = 12
const STRUT_EDGE_BYTES = 4
const EMPTY_INPUT = Object.freeze([])

export const layer_shell_enabled = (config) =>
  config?.layerShell === true || config?.waylandLayerShell === true || env('DOMINUX_WAYLAND_LAYER_SHELL') === '1'

const output_box = (state, outputId) => {
  const records = head_outputs(state)
  const record = records.find((entry) => entry.id === outputId) ?? records[0] ?? null
  if (record !== null) return { x: record.x, y: record.y, width: record.width, height: record.height }
  return {
    x: 0, y: 0,
    width: Math.max(1, Number(state?.screen?.width) || 1),
    height: Math.max(1, Number(state?.screen?.height) || 1),
  }
}

const anchored = (anchors, flag) => (anchors & flag) !== 0

export const layer_geometry = ({ output, anchors, size, margins }) => {
  const left = Number(margins?.left) || 0
  const right = Number(margins?.right) || 0
  const top = Number(margins?.top) || 0
  const bottom = Number(margins?.bottom) || 0
  const usableWidth = Math.max(0, output.width - left - right)
  const usableHeight = Math.max(0, output.height - top - bottom)
  const width = size?.width > 0 ? Math.min(size.width, usableWidth) : usableWidth
  const height = size?.height > 0 ? Math.min(size.height, usableHeight) : usableHeight
  const west = anchored(anchors, LAYER_ANCHORS.LEFT)
  const east = anchored(anchors, LAYER_ANCHORS.RIGHT)
  const north = anchored(anchors, LAYER_ANCHORS.TOP)
  const south = anchored(anchors, LAYER_ANCHORS.BOTTOM)
  const x = west
    ? output.x + left
    : east ? output.x + output.width - right - width : output.x + Math.round((output.width - width) / 2)
  const y = north
    ? output.y + top
    : south ? output.y + output.height - bottom - height : output.y + Math.round((output.height - height) / 2)
  return { x, y, width, height }
}

export const layer_strut = ({ geometry, output, screen, anchors, exclusiveZone, margins, layer }) => {
  const zone = Number(exclusiveZone) || 0
  if (zone <= 0 || layer === LAYER_NAMES.BACKGROUND || layer === LAYER_NAMES.OVERLAY) return null
  const screenWidth = Math.max(output.x + output.width, Number(screen?.width) || 0)
  const screenHeight = Math.max(output.y + output.height, Number(screen?.height) || 0)
  const partial = new Array(STRUT_PARTIAL_BYTES).fill(0)
  const edges = new Array(STRUT_EDGE_BYTES).fill(0)
  const startX = geometry.x
  const endX = Math.max(startX, geometry.x + geometry.width - 1)
  const startY = geometry.y
  const endY = Math.max(startY, geometry.y + geometry.height - 1)
  const leftMargin = Number(margins?.left) || 0
  const rightMargin = Number(margins?.right) || 0
  const topMargin = Number(margins?.top) || 0
  const bottomMargin = Number(margins?.bottom) || 0
  if (anchored(anchors, LAYER_ANCHORS.TOP)) {
    const thickness = Math.min(screenHeight, Math.max(0, output.y + topMargin + zone))
    edges[2] = thickness
    partial[2] = thickness
    partial[8] = startX
    partial[9] = endX
  } else if (anchored(anchors, LAYER_ANCHORS.BOTTOM)) {
    const thickness = Math.min(screenHeight, Math.max(0, screenHeight - (output.y + output.height) + bottomMargin + zone))
    edges[3] = thickness
    partial[3] = thickness
    partial[10] = startX
    partial[11] = endX
  } else if (anchored(anchors, LAYER_ANCHORS.LEFT)) {
    const thickness = Math.min(screenWidth, Math.max(0, output.x + leftMargin + zone))
    edges[0] = thickness
    partial[0] = thickness
    partial[4] = startY
    partial[5] = endY
  } else if (anchored(anchors, LAYER_ANCHORS.RIGHT)) {
    const thickness = Math.min(screenWidth, Math.max(0, screenWidth - (output.x + output.width) + rightMargin + zone))
    edges[1] = thickness
    partial[1] = thickness
    partial[6] = startY
    partial[7] = endY
  }
  return { edges, partial }
}

export const layer_window_type = (layer) => WINDOW_TYPES[layer] ?? WINDOW_TYPES[LAYER_NAMES.TOP]

export const layer_interactive = (layer, keyboard) => ({
  pointer: layer !== LAYER_NAMES.BACKGROUND,
  keyboard: Number(keyboard) === LAYER_KEYBOARD.EXCLUSIVE || Number(keyboard) === LAYER_KEYBOARD.ON_DEMAND,
})

const u32_bytes = (values) => {
  const bytes = new Uint8Array(values.length * 4)
  const view = new DataView(bytes.buffer)
  values.forEach((value, index) => view.setUint32(index * 4, value >>> 0, true))
  return bytes
}

const property_of = (state, window, name, type, data) => {
  const atom = state.atoms.intern(name)
  change_property(state, window, atom, state.atoms.intern(type), 32, data, 0)
  notify_property(state, window, atom, state.time, false)
  return null
}

const delete_of = (state, window, name) => {
  const atom = state.atoms.intern(name)
  delete_property(window, atom)
  notify_property(state, window, atom, state.time, true)
  return null
}

const apply_strut = (state, window, strut) => {
  if (strut === null) {
    delete_of(state, window, '_NET_WM_STRUT_PARTIAL')
    delete_of(state, window, '_NET_WM_STRUT')
    return null
  }
  property_of(state, window, '_NET_WM_STRUT_PARTIAL', 'CARDINAL', u32_bytes(strut.partial))
  property_of(state, window, '_NET_WM_STRUT', 'CARDINAL', u32_bytes(strut.edges))
  return null
}

const live_window = (state, entry) => {
  if (entry?.window === null || entry?.window === undefined) return null
  if (typeof entry.window === 'object') return state.resources?.get?.(entry.window.id) ?? entry.window
  return state.resources?.get?.(entry.window) ?? null
}

export const create_layer_bridge = (state, host = {}, options = {}) => {
  const enabled = options.enabled ?? layer_shell_enabled(state?.config ?? {})
  const layers = new Map()
  const surfaces_of = () => state.waylandSurfaces instanceof Map ? state.waylandSurfaces : new Map()

  const call = (name, ...args) => {
    const result = host?.call?.(name, ...args)
    if (result !== null && typeof result?.catch === 'function') result.catch(() => null)
    return result
  }

  const record_of = (surface, create = false) => {
    let record = layers.get(surface)
    if (record === undefined && create) {
      record = {
        surface, client: 0, layer: LAYER_NAMES.TOP, output: -1,
        size: { width: 0, height: 0 }, anchors: 0, exclusiveZone: 0,
        margins: { top: 0, right: 0, bottom: 0, left: 0 },
        keyboard: LAYER_KEYBOARD.NONE, mapped: false, geometry: null, strut: null,
      }
      layers.set(surface, record)
    }
    return record ?? null
  }

  const resolved_of = (record) => {
    const output = output_box(state, record.output)
    const geometry = layer_geometry({ output, anchors: record.anchors, size: record.size, margins: record.margins })
    const strut = layer_strut({
      geometry, output, screen: state.screen, anchors: record.anchors,
      exclusiveZone: record.exclusiveZone, margins: record.margins, layer: record.layer,
    })
    return { output, geometry, strut, interaction: layer_interactive(record.layer, record.keyboard) }
  }

  const apply_layer = (record) => {
    const entry = surfaces_of().get(record.surface)
    if (entry === undefined || entry === null) return null
    entry.kind = 'layer'
    entry.toplevel = false
    const window = live_window(state, entry) ?? create_window_for(state, entry)
    if (window === null) return null
    const resolved = resolved_of(record)
    record.geometry = resolved.geometry
    record.strut = resolved.strut
    window.attributes.overrideRedirect = true
    window.x = resolved.geometry.x
    window.y = resolved.geometry.y
    window.width = resolved.geometry.width
    window.height = resolved.geometry.height
    property_of(state, window, '_NET_WM_WINDOW_TYPE', 'ATOM', u32_bytes([state.atoms.intern(layer_window_type(record.layer))]))
    apply_strut(state, window, resolved.strut)
    if (!resolved.interaction.pointer) set_shape(window, 'input', EMPTY_INPUT)
    else set_shape(window, 'input', null)
    window.layer = { layer: record.layer, keyboard: resolved.interaction.keyboard, pointer: resolved.interaction.pointer }
    if (record.layer === LAYER_NAMES.BACKGROUND || record.layer === LAYER_NAMES.BOTTOM) lower_window(state, window)
    else raise_window(state, window)
    if (!window.mapped) {
      map_one(state, window)
      notify_map(state, window)
      notify_mapped(state, window)
    } else {
      notify_configure(state, window)
    }
    record.mapped = true
    record.window = window.id
    call('layer_configure', record.surface, resolved.geometry.width, resolved.geometry.height)
    return record
  }

  const unmap = (record) => {
    const entry = surfaces_of().get(record.surface)
    const window = entry === undefined ? null : live_window(state, entry)
    if (window !== null && window.mapped) {
      unmap_one(state, window)
      notify_unmap(state, window)
    }
    record.mapped = false
    return record
  }

  const handle = (event) => {
    if (!enabled) return null
    switch (event.type) {
      case EVENT_TYPES.LAYER_CREATE: {
        const record = record_of(event.a, true)
        record.client = event.b
        record.layer = event.c
        record.output = event.d
        return record
      }
      case EVENT_TYPES.LAYER_SIZE: {
        const record = record_of(event.a, true)
        record.size = { width: Math.max(0, Number(event.b) || 0), height: Math.max(0, Number(event.c) || 0) }
        return record
      }
      case EVENT_TYPES.LAYER_ANCHOR: {
        const record = record_of(event.a, true)
        record.anchors = Number(event.b) | 0
        return record
      }
      case EVENT_TYPES.LAYER_EXCLUSIVE: {
        const record = record_of(event.a, true)
        record.exclusiveZone = Number(event.b) || 0
        return record
      }
      case EVENT_TYPES.LAYER_MARGIN: {
        const record = record_of(event.a, true)
        record.margins = {
          top: Number(event.b) || 0, right: Number(event.c) || 0,
          bottom: Number(event.d) || 0, left: Number(event.width) || 0,
        }
        return record
      }
      case EVENT_TYPES.LAYER_LAYER: {
        const record = record_of(event.a, true)
        record.layer = Number(event.b) | 0
        return record
      }
      case EVENT_TYPES.LAYER_KEYBOARD: {
        const record = record_of(event.a, true)
        record.keyboard = Number(event.b) | 0
        return record
      }
      case EVENT_TYPES.LAYER_MAP: {
        const record = record_of(event.a)
        return record === null ? null : apply_layer(record)
      }
      case EVENT_TYPES.LAYER_UNMAP: {
        const record = record_of(event.a)
        return record === null ? null : unmap(record)
      }
      case EVENT_TYPES.SURFACE_DEL: {
        layers.delete(event.a)
        return null
      }
      default: return null
    }
  }

  const stop = () => {
    for (const record of layers.values()) {
      const entry = surfaces_of().get(record.surface)
      if (entry !== undefined) destroy_entry_window(state, entry)
    }
    layers.clear()
    return null
  }

  return { handle, stop, layers, enabled, resolved_of, state_of: () => ({ enabled, layers: layers.size }) }
}

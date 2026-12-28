// head-layout — apply a multi-head layout to the virtual root: screen bounds,
// root window, millimetres, pointer clamp, input bounds, view and root image.

import { layout_bounds } from './layout.js'
import { apply_view } from 'rt:x11/server/view.js'
import { masters_of } from 'rt:x11/server/input/masters.js'
import { carry_damage } from '../server/damage-frame.js'
import { active_heads, head_origin, primary_head, update_output_records } from './head-model.js'

const MM_PER_INCH = 25.4
const DPI = 96

const dpi_mm = (pixels) => Math.round((pixels * MM_PER_INCH) / DPI)

export const resize_input_devices = (state, width, height) => {
  for (const device of state.input?.evdev ?? []) {
    device.width = width
    device.height = height
  }
  return null
}

const clamp_one = (pointer, width, height) => {
  if (pointer === undefined || pointer === null) return null
  pointer.x = Math.max(0, Math.min(pointer.x, width - 1))
  pointer.y = Math.max(0, Math.min(pointer.y, height - 1))
  return null
}

export const clamp_pointer = (state) => {
  const width = Math.max(1, state.screen.width)
  const height = Math.max(1, state.screen.height)
  const masters = masters_of(state)
  if (masters instanceof Map && masters.size > 0) {
    for (const pair of masters.values()) clamp_one(pair.pointer, width, height)
    return null
  }
  return clamp_one(state.input?.pointer, width, height)
}

export const refresh_view = (state) => {
  if (state.config?.magnify === true || state.view?.active === true) {
    apply_view(state, { width: state.screen.width, height: state.screen.height })
  }
  return state.view ?? null
}

const screen_mm = (primary, bounds) => {
  if (primary === null) return { mmWidth: dpi_mm(bounds.width), mmHeight: dpi_mm(bounds.height) }
  const baseWidth = primary.mmWidth > 0 ? primary.mmWidth : dpi_mm(primary.width)
  const baseHeight = primary.mmHeight > 0 ? primary.mmHeight : dpi_mm(primary.height)
  const width = primary.width > 0 ? Math.round((baseWidth * bounds.width) / primary.width) : baseWidth
  const height = primary.height > 0 ? Math.round((baseHeight * bounds.height) / primary.height) : baseHeight
  return { mmWidth: width, mmHeight: height }
}

export const bind_root_scanout = (state, image, width = state.screen.width, height = state.screen.height) => {
  const root = state.resources.get(state.screen.root)
  if (root === null || root === undefined || image === null || image === undefined) return null
  image.opaque = root.depth !== 32
  root.image = image
  root.imageWidth = width
  root.imageHeight = height
  return null
}

export const resize_root_image = (state, width, height) => {
  const backend = state.backend
  const renderer = backend?.renderer
  const existing = backend?.rootImage ?? null
  if (existing !== null && existing !== undefined && existing.width === width && existing.height === height) {
    bind_root_scanout(state, existing, width, height)
    return existing
  }
  if (renderer === null || renderer === undefined || typeof renderer.image !== 'function') return existing
  const image = renderer.image(width, height)
  if (image === null || image === undefined || image instanceof Error) return existing
  if (existing !== null && existing !== image && typeof renderer.free_image === 'function') {
    renderer.free_image(existing)
  }
  backend.rootImage = image
  bind_root_scanout(state, image, width, height)
  return image
}

export const bind_single_root = (state, head, width, height) => {
  const backend = state.backend
  if (head === null || head === undefined) return null
  const has_root = backend.rootImage !== null && backend.rootImage !== undefined
  const image = has_root ? resize_root_image(state, width, height) : head.scanoutImage ?? null
  if (image === null || image === undefined) return null
  if (has_root) {
    head.scanoutImage = image
    head.ownsScanoutImage = false
    return image
  }
  if (head.ownsScanoutImage !== true && head.ownsScanoutImage !== false) head.ownsScanoutImage = true
  bind_root_scanout(state, image, width, height)
  return image
}

export const ensure_virtual_root = (state) => {
  const backend = state.backend
  if (backend === null || backend === undefined || backend.multihead !== true) return backend?.rootImage ?? null
  const width = Math.max(1, state.screen.width)
  const height = Math.max(1, state.screen.height)
  const existing = backend.rootImage ?? null
  const image = resize_root_image(state, width, height)
  if (image === null || image === undefined) return existing
  for (const head of active_heads(backend)) {
    if (head.ownsScanoutImage === true) head.ownsScanoutImage = false
    head.scanoutImage = image
  }
  if (image !== existing) backend.wallpaperDirty = true
  return image
}

export const relayout_screen = (state, { damage = true } = {}) => {
  const backend = state.backend
  if (backend === null || backend === undefined) return null
  const heads = active_heads(backend)
  const bounds = layout_bounds(heads.map((head) => ({
    x: head.x ?? 0,
    y: head.y ?? 0,
    width: head.width ?? 0,
    height: head.height ?? 0,
    active: head.active !== false,
  })))
  if (bounds.x !== 0 || bounds.y !== 0) {
    for (const head of heads) {
      head.x = (head.x ?? 0) - bounds.x
      head.y = (head.y ?? 0) - bounds.y
    }
  }
  backend.layoutOrigin = { x: 0, y: 0 }
  const width = Math.max(1, bounds.width)
  const height = Math.max(1, bounds.height)
  const primary = primary_head(backend)
  const mm = screen_mm(primary, { width, height })
  state.screen.width = width
  state.screen.height = height
  state.screen.mmWidth = mm.mmWidth
  state.screen.mmHeight = mm.mmHeight
  const root = state.resources.get(state.screen.root)
  if (root !== undefined && root !== null) {
    root.width = width
    root.height = height
  }
  clamp_pointer(state)
  resize_input_devices(state, width, height)
  refresh_view(state)
  if (backend.multihead === true) {
    ensure_virtual_root(state)
  } else {
    bind_single_root(state, primary, width, height)
  }
  update_output_records(state)
  backend.layoutKey = `${head_origin(backend).x},${head_origin(backend).y},${width},${height}`
  backend.wallpaperDirty = true
  backend.sceneBoxes = null
  backend.sceneScratch = null
  if (damage === true) carry_damage(state, [{ x: 0, y: 0, width, height }])
  state.flushRequested = true
  return { x: bounds.x, y: bounds.y, width, height }
}

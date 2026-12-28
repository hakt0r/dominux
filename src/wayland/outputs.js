import { the_error } from '../async.js'
import { active_heads, mode_height, mode_width, primary_head } from '../backend/head-model.js'
import { absolute_position } from 'rt:x11/server/windows.js'
import { clamp_scale, head_scale, logical_to_pixels, output_scale as integer_scale, session_scale } from './scale.js'
const NULL_SIZE = Object.freeze({ width: 640, height: 480 })
const DEFAULT_REFRESH = 60000

const positive = (value) => (Number.isFinite(value) && value > 0 ? Math.trunc(value) : null)
const rotated = (transform) => transform === 1 || transform === 3 || transform === 5 || transform === 7
const transform_of = (head) => {
  const value = Number(head?.transform ?? head?.rotation)
  if (!Number.isFinite(value)) return 0
  if (value === 90) return 1
  if (value === 180) return 2
  if (value === 270) return 3
  return value >= 0 && value <= 7 ? Math.trunc(value) : 0
}
export const logical_geometry = (record) => {
  const scale = clamp_scale(record?.fractionalScale ?? 120)
  const width = Number(record?.width ?? 0)
  const height = Number(record?.height ?? 0)
  const swap = rotated(record?.transform ?? 0)
  return {
    x: Math.round((Number(record?.x ?? 0) * 120) / scale),
    y: Math.round((Number(record?.y ?? 0) * 120) / scale),
    width: Math.max(1, Math.round(((swap ? height : width) * 120) / scale)),
    height: Math.max(1, Math.round(((swap ? width : height) * 120) / scale)),
  }
}
const output_record = (state, head, id, index) => {
  const mode = head.mode ?? null
  const hz = Number(mode?.vrefresh ?? mode?.refresh ?? head.refresh)
  const name = head.name ?? `head-${index}`
  const make = head.make ?? 'dominux'
  const model = head.model ?? name
  return {
    id,
    width: positive(mode_width(mode)) ?? positive(head.width) ?? NULL_SIZE.width,
    height: positive(mode_height(mode)) ?? positive(head.height) ?? NULL_SIZE.height,
    x: Number.isFinite(head.x) ? Math.trunc(head.x) : 0,
    y: Number.isFinite(head.y) ? Math.trunc(head.y) : 0,
    refresh: Number.isFinite(hz) && hz > 0 ? Math.round(hz * 1000) : DEFAULT_REFRESH,
    scale: integer_scale(state, head_scale(state, head)),
    transform: transform_of(head),
    name,
    description: head.description ?? `${name} (${make} ${model})`,
    make,
    model,
    physicalWidth: positive(head.mmWidth) ?? 0,
    physicalHeight: positive(head.mmHeight) ?? 0,
    fractionalScale: head_scale(state, head),
  }
}
export const head_outputs = (state) => {
  const heads = active_heads(state?.backend)
  if (heads.length === 0) return []
  const primary = primary_head(state.backend)
  const used = new Set([0])
  return heads.map((head, index) => {
    let id = 0
    if (head !== primary) {
      id = Number.isInteger(head.outputId) && head.outputId > 0 ? head.outputId : index + 1
      while (used.has(id)) id += 1
      used.add(id)
    }
    return output_record(state, head, id, index)
  }).sort((left, right) => left.id - right.id)
}
const signature_of = (record) =>
  [record.width, record.height, record.x, record.y, record.refresh, record.scale, record.transform].join(',')
const meta_of = (record) =>
  [record.name, record.description, record.make, record.model, record.physicalWidth, record.physicalHeight].join(',')
const logical_of = (record) => {
  const point = logical_geometry(record)
  return `${point.x},${point.y},${point.width},${point.height}`
}
const store_of = (state) => {
  if (state.waylandOutputs === undefined || state.waylandOutputs === null) {
    state.waylandOutputs = { records: new Map(), legacy: null }
  }
  return state.waylandOutputs
}
const call_optional = (
  commands,
  name,
  ...args
) => (typeof commands?.[name] === 'function' ? Promise.resolve(commands[name](...args)).catch(the_error) : null)
const sync_legacy = async (state, commands) => {
  if (typeof commands?.output !== 'function') return 0
  const width = positive(state.screen?.width) ?? NULL_SIZE.width
  const height = positive(state.screen?.height) ?? NULL_SIZE.height
  const scale = integer_scale(state)
  const signature = `${width}x${height}@${scale}`
  const store = store_of(state)
  if (store.legacy === signature) return 0
  store.legacy = signature
  return Promise.resolve(commands.output(width, height, scale, 'dominux', 'dominux', 'dominux display')).catch(
    the_error,
  )
}
export const surface_scale_for = (state, entry) => {
  const outputs = entry?.outputs
  if (!(outputs instanceof Set) || outputs.size === 0) return session_scale(state)
  let best = 0
  for (const record of head_outputs(state)) if (outputs.has(record.id)) best = Math.max(best, record.fractionalScale)
  return best > 0 ? clamp_scale(best) : session_scale(state)
}
const surface_box = (state, surfaces, entry) => {
  if (entry === null || entry === undefined || entry.cursor === true) return null
  const window = typeof entry.window === 'object' && entry.window !== null
    ? entry.window
    : state.resources?.get(entry.window)
  if (window !== null && window !== undefined) {
    if (window.mapped === false) return null
    const origin = state.resources?.has?.(window.id) === true
      ? absolute_position(state, window)
      : { x: window.x ?? 0, y: window.y ?? 0 }
    return { x: origin.x, y: origin.y, width: window.width ?? 0, height: window.height ?? 0 }
  }
  if (typeof entry.x === 'number' && typeof entry.width === 'number') {
    return entry.mapped === false ? null : { x: entry.x, y: entry.y ?? 0, width: entry.width, height: entry.height }
  }
  const parent =
    surfaces instanceof Map && entry.parent !== null && entry.parent !== undefined && surfaces.has(entry.parent)
      ? surfaces.get(entry.parent)
      : null
  if (parent === null) return null
  const parentBox = surface_box(state, surfaces, parent)
  if (parentBox === null) return null
  const scale = surface_scale_for(state, parent)
  const width = entry.canvas?.width ?? positive(entry.width) ?? 0
  const height = entry.canvas?.height ?? positive(entry.height) ?? 0
  return width > 0 && height > 0
    ? {
      x: parentBox.x + logical_to_pixels(entry.x ?? 0, scale),
      y: parentBox.y + logical_to_pixels(entry.y ?? 0, scale),
      width,
      height,
    }
    : null
}
const overlaps = (box, record) =>
  box.x < record.x + record.width && box.y < record.y + record.height && box.x + box.width > record.x &&
  box.y + box.height > record.y
const sync_enter_leave = async (state, commands, records) => {
  const surfaces = state.waylandSurfaces
  if (!(surfaces instanceof Map)) return 0
  let changed = 0
  for (const entry of surfaces.values()) {
    const box = surface_box(state, surfaces, entry)
    const wanted = new Set(
      box === null ? [] : records.filter((record) => overlaps(box, record)).map((record) => record.id),
    )
    const current = entry.outputs instanceof Set ? entry.outputs : new Set()
    for (const id of current) {
      if (wanted.has(id)) continue
      if (typeof commands?.output_leave === 'function') await call_optional(commands, 'output_leave', entry.id, id)
      current.delete(id)
      changed += 1
    }
    for (const id of wanted) {
      if (current.has(id)) continue
      if (typeof commands?.output_enter === 'function') await call_optional(commands, 'output_enter', entry.id, id)
      current.add(id)
      changed += 1
    }
    entry.outputs = current
  }
  return changed
}
export const sync_surface_scales = async (state, commands) => {
  const surfaces = state.waylandSurfaces
  if (!(surfaces instanceof Map) || typeof commands?.surface_scale !== 'function') return 0
  let count = 0
  for (const entry of surfaces.values()) {
    const scale = surface_scale_for(state, entry)
    if (entry.lastScale === scale) continue
    const result = await Promise.resolve(commands.surface_scale(entry.id, scale)).catch(the_error)
    if (result instanceof Error || (typeof result === 'number' && result < 0)) continue
    entry.lastScale = scale
    count += 1
  }
  return count
}
const sync_records = async (state, commands, records) => {
  const store = store_of(state)
  for (const record of records) {
    const previous = store.records.get(record.id) ?? null
    const meta = meta_of(record)
    const signature = signature_of(record)
    const logical = logical_of(record)
    if (previous === null) {
      await call_optional(
        commands,
        'output_meta',
        record.id,
        record.name,
        record.description,
        record.make,
        record.model,
        record.physicalWidth,
        record.physicalHeight,
      )
      await call_optional(
        commands,
        'output_add',
        record.id,
        record.width,
        record.height,
        record.x,
        record.y,
        record.refresh,
        record.scale,
        record.transform,
      )
      const point = logical_geometry(record)
      await call_optional(commands, 'output_logical', record.id, point.x, point.y, point.width, point.height)
      store.records.set(record.id, { signature, meta, logical })
      continue
    }
    let resendLogical = false
    if (previous.meta !== meta) {
      await call_optional(
        commands,
        'output_meta',
        record.id,
        record.name,
        record.description,
        record.make,
        record.model,
        record.physicalWidth,
        record.physicalHeight,
      )
      previous.meta = meta
    }
    if (previous.signature !== signature) {
      await call_optional(
        commands,
        'output_add',
        record.id,
        record.width,
        record.height,
        record.x,
        record.y,
        record.refresh,
        record.scale,
        record.transform,
      )
      previous.signature = signature
      resendLogical = true
    }
    if (resendLogical || previous.logical !== logical) {
      const point = logical_geometry(record)
      await call_optional(commands, 'output_logical', record.id, point.x, point.y, point.width, point.height)
      previous.logical = logical
    }
  }
  return new Set(records.map((record) => record.id))
}
export const sync_outputs = async (state, commands) => {
  const store = store_of(state)
  const records = head_outputs(state)
  if (records.length === 0 || typeof commands?.output_add !== 'function') {
    if (store.records.size > 0 && typeof commands?.output_remove === 'function') {
      for (const id of [...store.records.keys()]) await call_optional(commands, 'output_remove', id)
    }
    store.records.clear()
    await sync_legacy(state, commands)
    return sync_surface_scales(state, commands)
  }
  store.legacy = null
  const wanted = await sync_records(state, commands, records)
  await sync_enter_leave(state, commands, records)
  for (const id of [...store.records.keys()]) {
    if (wanted.has(id)) continue
    await call_optional(commands, 'output_remove', id)
    store.records.delete(id)
  }
  return sync_surface_scales(state, commands)
}
export const output_update = (state, commands) => sync_outputs(state, commands)

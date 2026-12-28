import { noop, the_error } from '../async.js'
import { CONSTRAINT_KINDS, CONSTRAINT_LIFETIMES, EVENT_TYPES } from './events.js'
const FIXED_SCALE = 256

const LOCK = CONSTRAINT_KINDS.LOCK
const CONFINE = CONSTRAINT_KINDS.CONFINE
const ONESHOT = CONSTRAINT_LIFETIMES.ONESHOT
const PERSISTENT = CONSTRAINT_LIFETIMES.PERSISTENT
const fixed_to_number = (value) => Number(value) / FIXED_SCALE
export const region_contains = (rects, x, y) => {
  if (!Array.isArray(rects)) return true
  return rects.some((r) => x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height)
}
const clamp_axis = (value, low, high) => Math.max(low, Math.min(high, value))
const distance_to_rect = (rect, x, y) => {
  const cx = clamp_axis(x, rect.x, rect.x + Math.max(0, rect.width - 1))
  const cy = clamp_axis(y, rect.y, rect.y + Math.max(0, rect.height - 1))
  return { x: cx, y: cy, distance: Math.hypot(cx - x, cy - y) }
}
export const clamp_to_region = (rects, x, y, bounds = null) => {
  if (rects === null || rects === undefined) {
    if (bounds === null || bounds === undefined) return { x, y }
    return {
      x: clamp_axis(x, 0, Math.max(0, (bounds.width ?? 0) - 1)),
      y: clamp_axis(y, 0, Math.max(0, (bounds.height ?? 0) - 1)),
    }
  }
  if (rects.length === 0 || region_contains(rects, x, y)) return { x, y }
  let best = null
  for (const rect of rects) {
    const candidate = distance_to_rect(rect, x, y)
    if (best === null || candidate.distance < best.distance) best = candidate
  }
  return best === null ? { x, y } : { x: best.x, y: best.y }
}
export const create_constraint_bridge = (state, host = {}, options = {}) => {
  const constraints = new Map()
  const bySurface = new Map()
  const warp = typeof options.warp === 'function' ? options.warp : noop
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const call = (name, ...args) => {
    if (typeof host?.[name] === 'function') return Promise.resolve(host[name](...args)).catch(the_error)
    if (typeof host?.call === 'function') return Promise.resolve(host.call(name, ...args)).catch(the_error)
    return Promise.resolve(0)
  }
  const record_of = (id) => constraints.get(id) ?? null
  const active_record = (surface) => {
    for (const id of bySurface.get(surface) ?? []) {
      const record = constraints.get(id)
      if (record !== undefined && record.active && !record.defunct) return record
    }
    return null
  }
  const activate = async (id, active) => {
    const record = record_of(id)
    if (record === null) return null
    const wanted = active ? 1 : 0
    const result = await call('pointer_constraint_activate', id, wanted)
    if (result instanceof Error || (typeof result === 'number' && result < 0)) return null
    if (wanted && record.defunct) return null
    const was_active = record.active
    record.active = wanted === 1
    if (was_active && !record.active) {
      record.lastDeactivated = now()
      if (record.lifetime === ONESHOT) record.defunct = true
      if (record.hint !== null) {
        warp({ surface: record.surface, id: record.id, x: record.hint.x, y: record.hint.y })
        record.hint = null
      }
    }
    return record
  }
  const activate_surface = async (surface, active) => {
    for (const id of bySurface.get(surface) ?? new Set()) await activate(id, active)
    return null
  }
  const handle = (event) => {
    if (event.type === EVENT_TYPES.POINTER_CONSTRAINT) {
      const record = {
        id: event.b,
        surface: event.a,
        kind: event.c,
        lifetime: event.d,
        active: false,
        defunct: false,
        region: null,
        regionSet: false,
        hint: null,
        lastDeactivated: null,
      }
      constraints.set(record.id, record)
      if (!bySurface.has(record.surface)) bySurface.set(record.surface, new Set())
      bySurface.get(record.surface).add(record.id)
      return record
    }
    if (event.type === EVENT_TYPES.CONSTRAINT_REGION) {
      const record = record_of(event.a)
      if (record === null) return null
      if (event.c < 0 && event.d < 0) {
        record.region = event.format === 0 ? null : []
        record.regionSet = event.format !== 0
        return record
      }
      if (!Array.isArray(record.region)) record.region = []
      record.region.push({ x: event.c, y: event.d, width: event.width, height: event.height })
      return record
    }
    if (event.type === EVENT_TYPES.CONSTRAINT_HINT) {
      const record = record_of(event.a)
      if (record === null) return null
      record.hint = { x: fixed_to_number(event.c), y: fixed_to_number(event.d) }
      return record
    }
    if (event.type === EVENT_TYPES.CONSTRAINT_DEL) {
      const record = record_of(event.a)
      if (record === null) return null
      constraints.delete(event.a)
      const set = bySurface.get(record.surface)
      if (set !== undefined) {
        set.delete(event.a)
        if (set.size === 0) bySurface.delete(record.surface)
      }
      return record
    }
    return null
  }
  const enter = async (surface, x, y) => {
    for (const id of bySurface.get(surface) ?? new Set()) {
      const record = constraints.get(id)
      if (record === undefined || record.defunct || record.active || record.lifetime !== PERSISTENT) continue
      if (record.kind === LOCK || (record.kind === CONFINE && region_contains(record.region, x, y))) {
        await activate(id, true)
      }
    }
    return null
  }
  return {
    constraints,
    bySurface,
    handle,
    activate,
    activate_surface,
    enter,
    leave: (surface) => activate_surface(surface, false),
    active_for: (surface) => active_record(surface),
    region_for: (surface) => active_record(surface)?.region ?? null,
    constraint_for: (surface) => active_record(surface) ?? null,
    is_locked: (surface) => active_record(surface)?.kind === LOCK,
    is_confined: (surface) => active_record(surface)?.kind === CONFINE,
  }
}

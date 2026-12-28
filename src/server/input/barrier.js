// barrier — XFixes pointer barrier geometry, blocking directions, device
// lists and per-master release tokens.

import { absolute_position } from 'rt:x11/server/windows.js'
import { deliver_xi_barrier } from 'rt:x11/server/ext/xinput-events.js'
import { master_pointer_id, pointer_of, resolve_master } from 'rt:x11/server/input/masters.js'
import { XFIXES_BARRIER_DIRECTION } from 'rt:x11/server/protocol/xfixes.js'

export const BARRIER_DIRECTION = XFIXES_BARRIER_DIRECTION

export const barrier_map = (state) => {
  if (state.pointerBarriers instanceof Map) return state.pointerBarriers
  const map = new Map()
  if (state.pointerBarriers instanceof Set) {
    for (const id of state.pointerBarriers) {
      map.set(id, { id, window: state.screen.root, x1: 0, y1: 0, x2: 0, y2: 0, directions: 0, devices: [] })
    }
  }
  state.pointerBarriers = map
  return map
}

export const store_barrier = (state, record) => {
  barrier_map(state).set(record.id, record)
  return record
}

export const destroy_barrier_record = (state, id) => {
  const map = barrier_map(state)
  const removed = map.delete(id)
  for (const master of state.input?.masters?.values?.() ?? []) master.barrierReleases?.delete(id)
  return removed
}

const next_event_id = (state) => {
  state.barrierEventId = (state.barrierEventId ?? 0) + 1
  return state.barrierEventId
}

const device_matches = (state, barrier, device, pair) => {
  const devices = barrier.devices ?? []
  if (devices.length === 0) return true
  const ids = new Set([device?.deviceid, device?.sourceid, master_pointer_id(state, pair)])
  for (const id of devices) if (id === 0 || ids.has(id)) return true
  return false
}

const root_geometry = (state, barrier) => {
  const window = state.resources?.get?.(barrier.window) ?? null
  const origin = window === null ? { x: 0, y: 0 } : absolute_position(state, window)
  const x1 = barrier.x1 + origin.x
  const y1 = barrier.y1 + origin.y
  const x2 = barrier.x2 + origin.x
  const y2 = barrier.y2 + origin.y
  return { x1, y1, x2, y2, left: Math.min(x1, x2), right: Math.max(x1, x2), top: Math.min(y1, y2), bottom: Math.max(y1, y2) }
}

const vertical_crossing = (geom, from, to) => {
  const x0 = geom.x1
  if (from.x < x0 && to.x >= x0) {
    const t = (x0 - from.x) / (to.x - from.x)
    const y = from.y + t * (to.y - from.y)
    return y >= geom.top && y <= geom.bottom ? 'positiveX' : null
  }
  if (from.x > x0 && to.x <= x0) {
    const t = (x0 - from.x) / (to.x - from.x)
    const y = from.y + t * (to.y - from.y)
    return y >= geom.top && y <= geom.bottom ? 'negativeX' : null
  }
  return null
}

const horizontal_crossing = (geom, from, to) => {
  const y0 = geom.y1
  if (from.y < y0 && to.y >= y0) {
    const t = (y0 - from.y) / (to.y - from.y)
    const x = from.x + t * (to.x - from.x)
    return x >= geom.left && x <= geom.right ? 'positiveY' : null
  }
  if (from.y > y0 && to.y <= y0) {
    const t = (y0 - from.y) / (to.y - from.y)
    const x = from.x + t * (to.x - from.x)
    return x >= geom.left && x <= geom.right ? 'negativeY' : null
  }
  return null
}

const crossing_of = (geom, barrier, from, to) => {
  if (barrier.x1 === barrier.x2) return vertical_crossing(geom, from, to)
  if (barrier.y1 === barrier.y2) return horizontal_crossing(geom, from, to)
  return null
}

const direction_flag = (direction) => {
  if (direction === 'positiveX') return BARRIER_DIRECTION.PositiveX
  if (direction === 'negativeX') return BARRIER_DIRECTION.NegativeX
  if (direction === 'positiveY') return BARRIER_DIRECTION.PositiveY
  return BARRIER_DIRECTION.NegativeY
}

const clamp_against = (barrier, geom, direction, to) => {
  if (direction === 'positiveX' && (barrier.directions & BARRIER_DIRECTION.PositiveX) !== 0) {
    return { x: Math.min(to.x, geom.x1 - 1), y: to.y }
  }
  if (direction === 'negativeX' && (barrier.directions & BARRIER_DIRECTION.NegativeX) !== 0) {
    return { x: Math.max(to.x, geom.x1), y: to.y }
  }
  if (direction === 'positiveY' && (barrier.directions & BARRIER_DIRECTION.PositiveY) !== 0) {
    return { x: to.x, y: Math.min(to.y, geom.y1 - 1) }
  }
  if (direction === 'negativeY' && (barrier.directions & BARRIER_DIRECTION.NegativeY) !== 0) {
    return { x: to.x, y: Math.max(to.y, geom.y1) }
  }
  return to
}

const event_fields = (state, barrier, pair, device, eventid, position = null) => {
  const pointer = pointer_of(state, pair) ?? state.input?.pointer
  const x = position?.x ?? (pointer === null || pointer === undefined ? 0 : pointer.x)
  const y = position?.y ?? (pointer === null || pointer === undefined ? 0 : pointer.y)
  return {
    barrier: barrier.id,
    window: barrier.window ?? state.screen.root,
    root: state.screen.root,
    deviceid: device?.deviceid ?? master_pointer_id(state, pair),
    sourceid: device?.sourceid ?? 0,
    eventid,
    time: state.time,
    rootX: x,
    rootY: y,
    dx: 0,
    dy: 0,
    flags: 0,
  }
}

const handle_crossing = (state, pair, barrier, geom, direction, from, to, device, releases) => {
  const held = releases.get(barrier.id)
  if (held?.released === true) {
    releases.delete(barrier.id)
    deliver_xi_barrier(state, pair, {
      ...event_fields(state, barrier, pair, device, held.eventid, to), type: 'leave', flags: 1,
    })
    return to
  }
  const clamped = clamp_against(barrier, geom, direction, to)
  if (held === undefined) {
    const eventid = next_event_id(state)
    releases.set(barrier.id, { eventid, released: false, time: state.time })
    deliver_xi_barrier(state, pair, {
      ...event_fields(state, barrier, pair, device, eventid, clamped), type: 'hit',
    })
  }
  return clamped
}

const in_contact = (barrier, geom, target) => {
  if (barrier.x1 === barrier.x2) {
    return Math.abs(target.x - geom.x1) <= 1 && target.y >= geom.top && target.y <= geom.bottom
  }
  if (barrier.y1 === barrier.y2) {
    return Math.abs(target.y - geom.y1) <= 1 && target.x >= geom.left && target.x <= geom.right
  }
  return false
}

const leave_hits = (state, pair, target, device, releases, skipId) => {
  const map = state.pointerBarriers
  for (const [id, held] of [...releases]) {
    if (id === skipId || held.released === true) continue
    const barrier = map.get(id)
    if (barrier === undefined) {
      releases.delete(id)
      continue
    }
    const geom = root_geometry(state, barrier)
    if (in_contact(barrier, geom, target)) continue
    releases.delete(id)
    deliver_xi_barrier(state, pair, {
      ...event_fields(state, barrier, pair, device, held.eventid, target), type: 'leave', flags: 0,
    })
  }
}

export const resolve_barrier_motion = (state, master, from, to, device) => {
  const pair = resolve_master(state, master)
  const map = state.pointerBarriers
  if (pair === null || !(map instanceof Map) || map.size === 0) return to
  const releases = pair.barrierReleases ?? (pair.barrierReleases = new Map())
  let target = { x: to.x, y: to.y }
  let touched = null
  for (const barrier of map.values()) {
    if (barrier === null || barrier === undefined) continue
    if (!device_matches(state, barrier, device, pair)) continue
    const geom = root_geometry(state, barrier)
    const direction = crossing_of(geom, barrier, from, target)
    if (direction === null) continue
    if ((barrier.directions & direction_flag(direction)) === 0) continue
    target = handle_crossing(state, pair, barrier, geom, direction, from, target, device, releases)
    touched = barrier.id
  }
  leave_hits(state, pair, target, device, releases, touched)
  return target
}

export const release_barrier = (state, master, barrierId, eventid) => {
  const pair = resolve_master(state, master)
  if (pair === null) return false
  const releases = pair.barrierReleases
  if (!(releases instanceof Map)) return false
  const held = releases.get(barrierId)
  if (held === undefined || held.released === true) return false
  if (eventid !== undefined && eventid !== null && eventid !== 0 && eventid !== held.eventid) return false
  held.released = true
  return true
}

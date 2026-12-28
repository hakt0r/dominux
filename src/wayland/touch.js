// touch — wl_seat.get_touch / wl_touch events plus seat capabilities and
// hotplug. Pure bridge over the host commands; the seat exposes the same
// methods for callers that own the X input translation.

import { SEAT_CAPABILITIES } from './events.js'

const SEAT_ID = 1
const the_error = (error) => error

export const POINTER = SEAT_CAPABILITIES.POINTER
export const KEYBOARD = SEAT_CAPABILITIES.KEYBOARD
export const TOUCH = SEAT_CAPABILITIES.TOUCH

export const capabilities_of = ({ pointer = true, keyboard = true, touch = false } = {}) =>
  (pointer ? POINTER : 0) | (keyboard ? KEYBOARD : 0) | (touch ? TOUCH : 0)

export const has_touch = (caps) => (Number(caps) & TOUCH) !== 0

export const create_touch_bridge = (host = {}, options = {}) => {
  const seat = options.seat ?? SEAT_ID
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const points = new Map()
  let capabilities = options.caps ?? capabilities_of({ touch: true })
  const send = (name, ...args) => {
    if (typeof host?.call === 'function') return Promise.resolve(host.call(name, ...args)).catch(the_error)
    if (typeof host?.[name] === 'function') return Promise.resolve(host[name](...args)).catch(the_error)
    return Promise.resolve(0)
  }
  const stamp = (time) => Math.trunc(time ?? now()) | 0
  const down = (surface, id, x, y, time) => {
    points.set(id, { id, surface, x, y })
    return send('touch_down', seat, surface, stamp(time), Math.trunc(id), Math.round(x), Math.round(y))
  }
  const motion = (id, x, y, time) => {
    const point = points.get(id)
    if (point === undefined) return Promise.resolve(-1)
    point.x = x
    point.y = y
    return send('touch_motion', seat, stamp(time), Math.trunc(id), Math.round(x), Math.round(y))
  }
  const up = (id, time) => {
    points.delete(id)
    return send('touch_up', seat, stamp(time), Math.trunc(id))
  }
  const frame = () => send('touch_frame', seat)
  const cancel = () => {
    points.clear()
    return send('touch_cancel', seat)
  }
  const capabilities_set = (caps) => {
    capabilities = Number(caps) >>> 0
    if (!has_touch(capabilities) && points.size > 0) return cancel().then(() => set_caps(capabilities))
    return set_caps(capabilities)
  }
  const set_caps = (caps) => send('seat_capabilities', seat, caps >>> 0)
  const hotplug = (present) => capabilities_set(capabilities_of({ touch: Boolean(present) }))
  const handle = (event) => null
  return {
    down,
    motion,
    up,
    frame,
    cancel,
    hotplug,
    capabilities: () => capabilities,
    capabilities_set,
    has_touch: () => has_touch(capabilities),
    points,
    handle,
  }
}

export const create_touch = create_touch_bridge

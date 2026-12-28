import { call_host } from './host_call.js'
const FIXED_SCALE = 256
const SEAT_ID = 1
const SWIPE_FINGERS = 3
const PINCH_FINGERS = 2

export const to_fixed = (value) => Math.round(Number(value ?? 0) * FIXED_SCALE)
export const create_gesture_bridge = (host = {}, options = {}) => {
  const seat = options.seat ?? SEAT_ID
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const send = (name, ...args) => call_host(host, name, ...args)
  const stamp = (value) => Math.trunc(value ?? now()) | 0
  const fixed_of = (opts) => (opts.fixed === true ? 1 : FIXED_SCALE)
  const begin = (name, time, fingers, fallback) => send(name, seat, stamp(time), Math.trunc(fingers ?? fallback))
  const end = (name, time, cancelled) => send(name, seat, stamp(time), cancelled ? 1 : 0)
  const swipe_begin = (time, fingers) => begin('gesture_swipe_begin', time, fingers, SWIPE_FINGERS)
  const swipe_update = (time, dx, dy, opts = {}) => {
    const scale = fixed_of(opts)
    return send(
      'gesture_swipe_update',
      seat,
      stamp(time),
      Math.round(Number(dx ?? 0) * scale),
      Math.round(Number(dy ?? 0) * scale),
    )
  }
  const swipe_end = (time, cancelled = 0) => end('gesture_swipe_end', time, cancelled)
  const pinch_begin = (time, fingers) => begin('gesture_pinch_begin', time, fingers, PINCH_FINGERS)
  const pinch_update = (time, dx, dy, scale = 1, rotation = 0, opts = {}) => {
    const fixed = fixed_of(opts)
    return send(
      'gesture_pinch_update',
      seat,
      stamp(time),
      Math.round(Number(dx ?? 0) * fixed),
      Math.round(Number(dy ?? 0) * fixed),
      Math.round(Number(scale ?? 1) * fixed),
      Math.round(Number(rotation ?? 0) * fixed),
    )
  }
  const pinch_end = (time, cancelled = 0) => end('gesture_pinch_end', time, cancelled)
  const hold_begin = (time, fingers) => begin('gesture_hold_begin', time, fingers, SWIPE_FINGERS)
  const hold_end = (time, cancelled = 0) => end('gesture_hold_end', time, cancelled)
  const state = { swipe: false, pinch: false, hold: false, last: null }
  const touchpad = (event, opts = {}) => {
    const time = opts.timeMs ?? event?.time ?? now()
    if (event?.type === 'pinch' || event?.pinch !== undefined) {
      if (!state.pinch) {
        state.pinch = true
        pinch_begin(time, opts.fingers ?? PINCH_FINGERS)
      }
      const detents = Number(event.detents ?? event.pinch ?? 0)
      return pinch_update(time, opts.dx ?? 0, opts.dy ?? 0, Math.exp(detents * 0.05), opts.rotation ?? 0).then(() => {
        if (opts.finish !== true) return null
        state.pinch = false
        return pinch_end(time, opts.cancelled ?? 0)
      })
    }
    if (event?.type === 'gesture' || event?.horizontal !== undefined || event?.vertical !== undefined) {
      if (!state.swipe) {
        state.swipe = true
        swipe_begin(time, Number(event?.fingers ?? opts.fingers ?? SWIPE_FINGERS))
      }
      const dx = Number(event?.dx ?? event?.scrollX ?? event?.horizontal ?? 0)
      const dy = Number(event?.dy ?? event?.scrollY ?? event?.vertical ?? 0)
      return swipe_update(time, dx, dy, opts).then(() => {
        if (opts.finish !== true) return null
        state.swipe = false
        return swipe_end(time, opts.cancelled ?? 0)
      })
    }
    if (event?.type === 'hold') {
      if (!state.hold) {
        state.hold = true
        return hold_begin(time, opts.fingers ?? SWIPE_FINGERS)
      }
      if (opts.finish === true) {
        state.hold = false
        return hold_end(time, opts.cancelled ?? 0)
      }
    }
    return Promise.resolve(0)
  }
  return {
    swipe_begin,
    swipe_update,
    swipe_end,
    pinch_begin,
    pinch_update,
    pinch_end,
    hold_begin,
    hold_end,
    touchpad,
    state: () => ({ ...state }),
  }
}

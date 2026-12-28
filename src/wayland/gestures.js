// gestures — zwp_pointer_gestures_v1 swipe, pinch and hold events. Touchpad
// deltas are logical surface units; the host command takes wl_fixed values.

const FIXED_SCALE = 256
const SEAT_ID = 1
const the_error = (error) => error

export const GESTURE_SWIPE = 1
export const GESTURE_PINCH = 2
export const GESTURE_HOLD = 3
export const SWIPE_FINGERS = 3
export const PINCH_FINGERS = 2

export const to_fixed = (value) => Math.round(Number(value ?? 0) * FIXED_SCALE)

export const create_gesture_bridge = (host = {}, options = {}) => {
  const seat = options.seat ?? SEAT_ID
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const send = (name, ...args) => {
    if (typeof host?.call === 'function') return Promise.resolve(host.call(name, ...args)).catch(the_error)
    if (typeof host?.[name] === 'function') return Promise.resolve(host[name](...args)).catch(the_error)
    return Promise.resolve(0)
  }
  const stamp = (value) => Math.trunc(value ?? now()) | 0
  const swipe_begin = (time, fingers = SWIPE_FINGERS) =>
    send('gesture_swipe_begin', seat, stamp(time), Math.trunc(fingers))
  const swipe_update = (time, dx, dy, opts = {}) => {
    const scale = opts.fixed === true ? 1 : FIXED_SCALE
    return send('gesture_swipe_update', seat, stamp(time),
      Math.round(Number(dx ?? 0) * scale), Math.round(Number(dy ?? 0) * scale))
  }
  const swipe_end = (time, cancelled = 0) =>
    send('gesture_swipe_end', seat, stamp(time), cancelled ? 1 : 0)
  const pinch_begin = (time, fingers = PINCH_FINGERS) =>
    send('gesture_pinch_begin', seat, stamp(time), Math.trunc(fingers))
  const pinch_update = (time, dx, dy, scale = 1, rotation = 0, opts = {}) => {
    const fixed = opts.fixed === true ? 1 : FIXED_SCALE
    return send('gesture_pinch_update', seat, stamp(time),
      Math.round(Number(dx ?? 0) * fixed), Math.round(Number(dy ?? 0) * fixed),
      Math.round(Number(scale ?? 1) * fixed), Math.round(Number(rotation ?? 0) * fixed))
  }
  const pinch_end = (time, cancelled = 0) =>
    send('gesture_pinch_end', seat, stamp(time), cancelled ? 1 : 0)
  const hold_begin = (time, fingers = SWIPE_FINGERS) =>
    send('gesture_hold_begin', seat, stamp(time), Math.trunc(fingers))
  const hold_end = (time, cancelled = 0) =>
    send('gesture_hold_end', seat, stamp(time), cancelled ? 1 : 0)
  const state = { swipe: false, pinch: false, hold: false, last: null }
  const touchpad = (event, opts = {}) => {
    const time = opts.timeMs ?? event?.time ?? now()
    if (event?.type === 'pinch' || event?.pinch !== undefined) {
      if (!state.pinch) {
        state.pinch = true
        pinch_begin(time, opts.fingers ?? PINCH_FINGERS)
      }
      const detents = Number(event.detents ?? event.pinch ?? 0)
      const scale = Math.exp(detents * 0.05)
      return pinch_update(time, opts.dx ?? 0, opts.dy ?? 0, scale, opts.rotation ?? 0).then(() => {
        if (opts.finish === true) {
          state.pinch = false
          return pinch_end(time, opts.cancelled ?? 0)
        }
        return null
      })
    }
    if (event?.type === 'gesture' || event?.horizontal !== undefined || event?.vertical !== undefined) {
      const fingers = Number(event?.fingers ?? opts.fingers ?? SWIPE_FINGERS)
      if (!state.swipe) {
        state.swipe = true
        swipe_begin(time, fingers)
      }
      const dx = Number(event?.dx ?? event?.scrollX ?? event?.horizontal ?? 0)
      const dy = Number(event?.dy ?? event?.scrollY ?? event?.vertical ?? 0)
      return swipe_update(time, dx, dy, opts).then(() => {
        if (opts.finish === true) {
          state.swipe = false
          return swipe_end(time, opts.cancelled ?? 0)
        }
        return null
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
    swipe_begin, swipe_update, swipe_end,
    pinch_begin, pinch_update, pinch_end,
    hold_begin, hold_end,
    touchpad,
    state: () => ({ ...state }),
  }
}

export const create_gestures = create_gesture_bridge

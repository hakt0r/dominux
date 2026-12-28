// relative_pointer — zwp_relative_pointer_v1 motion deltas, encoded in wl_fixed
// and microsecond uptime for the host command.

const FIXED_SCALE = 256
const SEAT_ID = 1
const noop = () => {}
const the_error = (error) => error

export const FIXED = FIXED_SCALE
export const to_fixed = (value) => Math.round(Number(value) * FIXED_SCALE)
export const from_fixed = (value) => Number(value) / FIXED_SCALE

export const split_utime = (time_ms) => {
  const micros = BigInt(Math.max(0, Math.round(Number(time_ms) * 1000)))
  return { hi: Number((micros >> 32n) & 0xffffffffn), lo: Number(micros & 0xffffffffn) }
}

export const encode_motion = (dx, dy, options = {}) => {
  const fixed = options.fixed === true
  const scale = fixed ? 1 : FIXED_SCALE
  const dxUnaccel = options.dxUnaccel ?? options.unaccelX ?? dx
  const dyUnaccel = options.dyUnaccel ?? options.unaccelY ?? dy
  return {
    dx: Math.round(Number(dx ?? 0) * scale),
    dy: Math.round(Number(dy ?? 0) * scale),
    dxUnaccel: Math.round(Number(dxUnaccel ?? 0) * scale),
    dyUnaccel: Math.round(Number(dyUnaccel ?? 0) * scale),
  }
}

export const create_relative_pointer_bridge = (host = {}) => {
  const send = (name, ...args) => {
    if (typeof host?.call === 'function') return Promise.resolve(host.call(name, ...args)).catch(the_error)
    if (typeof host?.[name] === 'function') return Promise.resolve(host[name](...args)).catch(the_error)
    return Promise.resolve(0)
  }
  const motion = (dx, dy, options = {}) => {
    const encoded = encode_motion(dx, dy, options)
    const time = options.timeMs ?? options.time ?? (options.now?.() ?? Date.now())
    const seat = options.seat ?? SEAT_ID
    return send('relative_motion', seat, Math.trunc(time) | 0, encoded.dx | 0, encoded.dy | 0,
      encoded.dxUnaccel | 0, encoded.dyUnaccel | 0)
  }
  const handle = (event) => null
  return { motion, relative_motion: motion, handle }
}

export const create_relative_pointer = create_relative_pointer_bridge
export const create_relative = create_relative_pointer_bridge

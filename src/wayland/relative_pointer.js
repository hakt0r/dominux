const FIXED_SCALE = 256; const SEAT_ID = 1; const the_error = (error) => error; export const to_fixed = (value) => Math.round(Number(value) * FIXED_SCALE); export const split_utime = (time_ms) => {
  const micros = BigInt(Math.max(0, Math.round(Number(time_ms) * 1000))); return { hi: Number((micros >> 32n) & 0xffffffffn), lo: Number(micros & 0xffffffffn) } }
export const encode_motion = (dx, dy, options = {}) => {
  const scale = options.fixed === true ? 1 : FIXED_SCALE; const dxUnaccel = options.dxUnaccel ?? options.unaccelX ?? dx; const dyUnaccel = options.dyUnaccel ?? options.unaccelY ?? dy; return {
    dx: Math.round(Number(dx ?? 0) * scale), dy: Math.round(Number(dy ?? 0) * scale),
    dxUnaccel: Math.round(Number(dxUnaccel ?? 0) * scale), dyUnaccel: Math.round(Number(dyUnaccel ?? 0) * scale), } }
export const create_relative_pointer_bridge = (host = {}) => {
  const send = (name, ...args) => {
    if (typeof host?.call === 'function') return Promise.resolve(host.call(name, ...args)).catch(the_error); if (typeof host?.[name] === 'function') return Promise.resolve(host[name](...args)).catch(the_error); return Promise.resolve(0) }
  const motion = (dx, dy, options = {}) => {
    const encoded = encode_motion(dx, dy, options); const time = options.timeMs ?? options.time ?? (options.now?.() ?? Date.now()); return send('relative_motion', options.seat ?? SEAT_ID, Math.trunc(time) | 0, encoded.dx | 0, encoded.dy | 0, encoded.dxUnaccel | 0, encoded.dyUnaccel | 0) }
  return { motion, relative_motion: motion, handle: () => null } }

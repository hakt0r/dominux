// capture — GetImage + damage subscriptions into BGRA8888 frames. Source
// images are converted from the server byte order, damaged rectangles are
// coalesced and a direct-scanout guard keeps shared windows composited.

import { concat } from 'rt:x11/wire.js'
import {
  IMAGE_FORMAT,
  change_property_string,
  change_property_u32,
  damage_create,
  damage_destroy,
  damage_subtract,
  get_image,
  get_property,
  parse_get_image,
  parse_property,
  property_u32_values,
} from 'rt:x11/wire.js'

export const FRAME_FORMAT = 'bgra8888'
export const DIRECT_SCANOUT_PROPERTY = '_NET_WM_BYPASS_COMPOSITOR'
const PIXEL_BYTES = 4
const MAX_RECTS = 8
const the_error = (error) => error

const as_rect = (raw) => {
  if (raw === null || typeof raw !== 'object') return null
  const width = raw.w ?? raw.width
  const height = raw.h ?? raw.height
  return { x: Math.trunc(raw.x ?? 0), y: Math.trunc(raw.y ?? 0), w: Math.trunc(width ?? 0), h: Math.trunc(height ?? 0) }
}

export const normalize_rect = (raw, width, height) => {
  const rect = as_rect(raw)
  if (rect === null) return null
  const left = Math.max(0, rect.x)
  const top = Math.max(0, rect.y)
  const right = Math.min(width, rect.x + rect.w)
  const bottom = Math.min(height, rect.y + rect.h)
  if (right <= left || bottom <= top) return null
  return { x: left, y: top, w: right - left, h: bottom - top }
}

export const bounding_rect = (rects) => {
  if (!Array.isArray(rects) || rects.length === 0) return null
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const raw of rects) {
    const rect = as_rect(raw)
    if (rect === null || rect.w <= 0 || rect.h <= 0) continue
    left = Math.min(left, rect.x)
    top = Math.min(top, rect.y)
    right = Math.max(right, rect.x + rect.w)
    bottom = Math.max(bottom, rect.y + rect.h)
  }
  if (right <= left || bottom <= top) return null
  return { x: left, y: top, w: right - left, h: bottom - top }
}

const touches = (left, right) =>
  left.x <= right.x + right.w && right.x <= left.x + left.w &&
  left.y <= right.y + right.h && right.y <= left.y + left.h

const merge_pair = (left, right) => ({
  x: Math.min(left.x, right.x),
  y: Math.min(left.y, right.y),
  w: Math.max(left.x + left.w, right.x + right.w) - Math.min(left.x, right.x),
  h: Math.max(left.y + left.h, right.y + right.h) - Math.min(left.y, right.y),
})

const merge_until_stable = (rects) => {
  const list = [...rects]
  let merged = true
  while (merged) {
    merged = false
    for (let i = 0; i < list.length && !merged; i++) {
      for (let j = i + 1; j < list.length; j++) {
        if (!touches(list[i], list[j])) continue
        list[i] = merge_pair(list[i], list[j])
        list.splice(j, 1)
        merged = true
        break
      }
    }
  }
  return list
}

export const coalesce_rects = (rects, width, height, max_rects = MAX_RECTS) => {
  const clean = []
  for (const raw of Array.isArray(rects) ? rects : []) {
    const rect = normalize_rect(raw, width, height)
    if (rect !== null) clean.push(rect)
  }
  const merged = merge_until_stable(clean)
  const limited = merged.length > max_rects
    ? [bounding_rect(merged)].filter((rect) => rect !== null)
    : merged
  return limited.sort((left, right) => left.y - right.y || left.x - right.x)
}

export const tile_rects = (rects, tile_size, width, height) => {
  const size = Math.trunc(tile_size)
  const out = []
  for (const raw of Array.isArray(rects) ? rects : []) {
    const rect = normalize_rect(raw, width, height)
    if (rect === null) continue
    if (!(size > 0)) {
      out.push(rect)
      continue
    }
    for (let y = rect.y; y < rect.y + rect.h; y += size) {
      for (let x = rect.x; x < rect.x + rect.w; x += size) {
        out.push({ x, y, w: Math.min(size, rect.x + rect.w - x), h: Math.min(size, rect.y + rect.h - y) })
      }
    }
  }
  return out
}

export const convert_image_bytes = (bytes, width, height, { byte_order = 0, depth = 24 } = {}) => {
  const needed = width * height * PIXEL_BYTES
  if (!(bytes instanceof Uint8Array) || bytes.length < needed) {
    return new Error(`GetImage reply is truncated: expected ${needed} bytes, got ${bytes?.length ?? 0}`)
  }
  const out = new Uint8Array(needed)
  if (byte_order === 0) {
    out.set(bytes.subarray(0, needed))
    if (depth !== 32) for (let at = 3; at < needed; at += PIXEL_BYTES) out[at] = 0xff
    return out
  }
  for (let pixel = 0; pixel < width * height; pixel++) {
    const at = pixel * PIXEL_BYTES
    out[at] = bytes[at + 3]
    out[at + 1] = bytes[at + 2]
    out[at + 2] = bytes[at + 1]
    out[at + 3] = depth === 32 ? bytes[at] : 0xff
  }
  return out
}

export const read_image = async (connection, drawable, rect, options = {}) => {
  if (rect.w <= 0 || rect.h <= 0) return new Error('image rectangle is empty')
  let reply = null
  try {
    reply = await Promise.resolve(connection.roundtrip(get_image({
      drawable,
      x: rect.x,
      y: rect.y,
      width: rect.w,
      height: rect.h,
      plane_mask: 0xffffffff,
      format: IMAGE_FORMAT.ZPixmap,
    })))
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error))
  }
  if (reply instanceof Error) return reply
  if (!(reply instanceof Uint8Array) || reply.length < 32 || reply[0] !== 1) {
    return new Error('GetImage did not return a reply')
  }
  const image = parse_get_image(reply)
  const bytes = convert_image_bytes(image.data, rect.w, rect.h, {
    byte_order: options.byte_order ?? connection.image_byte_order ?? 0,
    depth: image.depth ?? options.depth ?? 24,
  })
  if (bytes instanceof Error) return bytes
  return { bytes, width: rect.w, height: rect.h, depth: image.depth }
}

export const capture_rects = async (connection, drawable, rects, options = {}) => {
  const parts = []
  const chosen = []
  for (const raw of rects) {
    const rect = normalize_rect(raw, options.width ?? 0xffff, options.height ?? 0xffff)
    if (rect === null) continue
    const image = await read_image(connection, drawable, rect, options)
    if (image instanceof Error) return image
    parts.push(image.bytes)
    chosen.push(rect)
  }
  if (chosen.length === 0) return new Error('no damage rectangles to capture')
  return { payload: concat(parts), rects: chosen }
}

export const capture_full = async (connection, drawable, { width, height, ...options } = {}) => {
  const rects = [{ x: 0, y: 0, w: width, h: height }]
  const captured = await capture_rects(connection, drawable, rects, { ...options, width, height })
  if (captured instanceof Error) return captured
  return { ...captured, full: true }
}

export const verify_readback = async (connection, drawable, rect, options = {}) => {
  const first = await read_image(connection, drawable, rect, options)
  if (first instanceof Error) return first
  const expected = rect.w * rect.h * PIXEL_BYTES
  if (first.bytes.length !== expected) {
    return new Error(`direct-scanout readback size mismatch: expected ${expected} bytes, got ${first.bytes.length}`)
  }
  if (options.compare === true) {
    const second = await read_image(connection, drawable, rect, options)
    if (second instanceof Error) return second
    if (second.bytes.length !== first.bytes.length) {
      return new Error('direct-scanout readback changed size between captures')
    }
    for (let index = 0; index < first.bytes.length; index++) {
      if (second.bytes[index] !== first.bytes[index]) {
        return new Error('direct-scanout readback was not stable between captures')
      }
    }
  }
  return { ok: true, width: rect.w, height: rect.h, bytes: first.bytes.length }
}

export const verify_direct_scanout_guard = async (connection, atoms, window, options = {}) => {
  const property = atoms?.[DIRECT_SCANOUT_PROPERTY]
  if (!property) return { ok: false, guarded: false, errors: ['the direct-scanout property atom is unknown'] }
  const expected = options.value ?? 1
  const reply = await Promise.resolve().then(() => connection.roundtrip(get_property({
    window, property, type: 0, offset: 0, length: 1,
  }))).catch(the_error)
  if (reply instanceof Error) return { ok: false, guarded: false, errors: [reply.message] }
  if (!(reply instanceof Uint8Array) || reply.length < 32 || reply[0] !== 1) {
    return { ok: false, guarded: false, errors: ['GetProperty did not return a reply for the direct-scanout guard'] }
  }
  const parsed = parse_property(reply)
  if (parsed.type === 0 || parsed.format !== 32) {
    return { ok: false, guarded: false, errors: ['the direct-scanout guard property is missing'] }
  }
  const value = property_u32_values(reply)[0] ?? null
  return value === expected
    ? { ok: true, guarded: true, value, property }
    : { ok: false, guarded: false, value, property, errors: [`direct-scanout guard is ${value}, expected ${expected}`] }
}

export const damage_rect = (event) => {
  if (event === null || typeof event !== 'object') return null
  const rect = event.rect ?? event.area ?? event
  return as_rect(rect)
}

const send_packet = async (connection, packet) => {
  if (connection === null || connection === undefined || typeof connection.send !== 'function') {
    return new Error('mesh capture: the X connection cannot send requests')
  }
  const result = await Promise.resolve().then(() => connection.send(packet)).catch(the_error)
  return result instanceof Error ? result : null
}

export const create_damage = async (connection, major, { damage, drawable, level = 0 }) => {
  if (!major) return null
  const error = await send_packet(connection, damage_create(major, { damage, drawable, level }))
  if (error !== null) return error
  return { ok: true, damage, drawable }
}

export const destroy_damage = async (connection, major, damage) => {
  if (!major || !damage) return null
  const error = await send_packet(connection, damage_destroy(major, damage))
  if (error !== null) return error
  return { ok: true }
}

export const subtract_damage = async (connection, major, damage) => {
  if (!major || !damage) return null
  const error = await send_packet(connection, damage_subtract(major, { damage }))
  if (error !== null) return error
  return { ok: true }
}

export const guard_direct_scanout = async (connection, atoms, window) => {
  const property = atoms?.[DIRECT_SCANOUT_PROPERTY]
  const cardinal = atoms?.CARDINAL
  if (!property || !cardinal) return { ok: false, guarded: false }
  const error = await send_packet(connection, change_property_u32(window, property, cardinal, [1]))
  if (error !== null) return error
  return { ok: true, guarded: true, property, value: 1 }
}

export const set_window_name = async (connection, window, atom, type, title) => {
  const error = await send_packet(connection, change_property_string(window, atom, type, title))
  if (error !== null) return error
  return { ok: true }
}

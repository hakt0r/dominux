// surface-bytes — a CPU/memfd frame surface compatible with the x11p
// presenter contract (`export(slot)` returns a mapped buffer descriptor).
// Mesh frames arrive as BGRA bytes and are written straight into each slot.

import { writeMemory } from 'rt:ffi'

const PROT_RW = 3
const MAP_SHARED = 1
const PIXEL_BYTES = 4
const the_error = (error) => error
const the_noop = () => {}

const write_at = async (shim, pointer, offset, bytes) => {
  let at = pointer
  if (typeof shim.ptr_offset === 'function') {
    at = await shim.ptr_offset(pointer, offset)
    if (at instanceof Error) return at
  } else if (offset !== 0) {
    return new Error('mesh surface: the shim has no ptr_offset for partial frame writes')
  }
  if (typeof shim.write_bytes === 'function') {
    const written = await shim.write_bytes(at, bytes)
    return written instanceof Error ? written : null
  }
  await writeMemory(at, bytes)
  return null
}

const row_bytes = (rect) => rect.w * PIXEL_BYTES

const rect_of = (raw, width, height) => {
  if (raw === null || typeof raw !== 'object') return null
  const x = Math.trunc(raw.x ?? 0)
  const y = Math.trunc(raw.y ?? 0)
  const w = Math.trunc(raw.w ?? raw.width ?? 0)
  const h = Math.trunc(raw.h ?? raw.height ?? 0)
  if (x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > width || y + h > height) return null
  return { x, y, w, h }
}

export const create_surface_bytes = (options = {}) => {
  const shim = options.shim ?? null
  const slots_count = Math.max(1, Math.floor(options.slots ?? 2))
  const name = options.name ?? 'dominux-mesh'
  const state = {
    shim,
    width: Math.max(0, Math.floor(options.width ?? 0)),
    height: Math.max(0, Math.floor(options.height ?? 0)),
    ring: { begin: () => 0 },
    slots: [],
  }

  const slot_of = (index) => {
    while (state.slots.length <= index) {
      state.slots.push({ index: state.slots.length, fd: null, pointer: null, size: 0, width: 0, height: 0, stride: 0 })
    }
    return state.slots[index]
  }

  const release = async (slot) => {
    if (slot.pointer !== null && shim !== null && typeof shim.munmap === 'function') {
      await Promise.resolve().then(() => shim.munmap(slot.pointer, slot.size)).catch(the_noop)
    }
    if (slot.fd !== null && shim !== null && typeof shim.close === 'function') {
      await Promise.resolve().then(() => shim.close(slot.fd)).catch(the_noop)
    }
    slot.fd = null
    slot.pointer = null
    slot.size = 0
    slot.width = 0
    slot.height = 0
    slot.stride = 0
  }

  const resize_slot = async (slot, width, height) => {
    if (slot.width === width && slot.height === height && slot.fd !== null) return null
    await release(slot)
    if (shim === null || typeof shim.memfd_create !== 'function' || typeof shim.mmap !== 'function') {
      return new Error('mesh surface: the connection has no memfd/mmap shim')
    }
    const stride = width * PIXEL_BYTES
    const size = stride * height
    const fd = await Promise.resolve().then(() => shim.memfd_create(`${name}-${slot.index}`, size)).catch(the_error)
    if (fd instanceof Error || !(fd >= 0)) return fd instanceof Error ? fd : new Error('mesh surface: memfd_create failed')
    const pointer = await Promise.resolve().then(() => shim.mmap(size, PROT_RW, MAP_SHARED, fd, 0)).catch(the_error)
    if (pointer instanceof Error || pointer === null) {
      await Promise.resolve().then(() => shim.close(fd)).catch(the_noop)
      return pointer instanceof Error ? pointer : new Error('mesh surface: mmap failed')
    }
    Object.assign(slot, { fd, pointer, size, width, height, stride })
    return null
  }

  const write_rects = async (slot, width, height, rects, payload) => {
    let offset = 0
    for (const raw of rects) {
      const rect = rect_of(raw, width, height)
      if (rect === null) return new Error('mesh surface: frame rect is outside the surface')
      for (let row = 0; row < rect.h; row++) {
        const count = row_bytes(rect)
        if (offset + count > payload.length) return new Error('mesh surface: frame payload is shorter than its rects')
        const target = (rect.y + row) * slot.stride + rect.x * PIXEL_BYTES
        const error = await write_at(shim, slot.pointer, target, payload.subarray(offset, offset + count)).catch(the_error)
        if (error instanceof Error) return error
        offset += count
      }
    }
    return offset
  }

  const write = async (index, frame = {}) => {
    if (shim === null) return new Error('mesh surface: the connection has no shim')
    const width = Math.floor(frame.width ?? state.width)
    const height = Math.floor(frame.height ?? state.height)
    if (!(width > 0) || !(height > 0)) return new Error('mesh surface: frame dimensions must be positive')
    state.width = width
    state.height = height
    const slot = slot_of(index)
    const resized = await resize_slot(slot, width, height)
    if (resized instanceof Error) return resized
    const payload = frame.payload instanceof Uint8Array ? frame.payload : new Uint8Array(0)
    const rects = Array.isArray(frame.rects) && frame.rects.length > 0
      ? frame.rects
      : [{ x: 0, y: 0, w: width, h: height }]
    const first = rects.length === 1 ? rect_of(rects[0], width, height) : null
    if (first !== null && first.x === 0 && first.y === 0 && first.w === width && first.h === height &&
        payload.length >= slot.stride * height) {
      const error = await write_at(shim, slot.pointer, 0, payload.subarray(0, slot.stride * height)).catch(the_error)
      if (error instanceof Error) return error
      return { ok: true, slot: index, width, height, stride: slot.stride }
    }
    const written = await write_rects(slot, width, height, rects, payload)
    if (written instanceof Error) return written
    return { ok: true, slot: index, width, height, stride: slot.stride, bytes: written }
  }

  const export_slot = (index) => {
    const slot = slot_of(index)
    if (slot.fd === null) return new Error('mesh surface: slot has not been written')
    return { fd: slot.fd, width: slot.width, height: slot.height, stride: slot.stride, top: 0 }
  }

  const close = async () => {
    for (const slot of state.slots) await release(slot)
    state.slots.length = 0
    return null
  }

  return {
    get width() { return state.width },
    get height() { return state.height },
    resize(width, height) {
      state.width = Math.max(0, Math.floor(width))
      state.height = Math.max(0, Math.floor(height))
      return { ok: true, width: state.width, height: state.height }
    },
    bind_ring(ring) {
      state.ring = ring ?? state.ring
    },
    write,
    export: (slot) => export_slot(slot),
    slots: () => state.slots.map((slot) => ({ ...slot })),
    close,
    slots_count,
  }
}

export const write_frame = (surface, slot, frame) => surface.write(slot, frame)

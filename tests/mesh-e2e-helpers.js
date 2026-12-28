import { assert, test } from 'test:runner'
import { mkdir, remove } from 'rt:io'
import { create_manager } from '../src/mesh/manager.js'
import { start_mesh } from '../src/subsystems/mesh/index.js'
import { control_path, control_request } from '../src/mesh/control.js'
import { create_source } from '../src/mesh/source.js'
import { encode_token } from '../src/mesh/config.js'

export const ROOT = 0x7b
export const SOURCE_XID = 0x400001
export const WINDOW = 'desktop-a/1/0x400001'
export const TOKEN = encode_token(Uint8Array.from({ length: 32 }, (_, index) => index + 1))
export const DAMAGE_MAJOR = 130
export const DAMAGE_FIRST_EVENT = 80
export const XI_MAJOR = 131
export const XTEST_MAJOR = 132

export const CREATE_WINDOW = 1
export const CHANGE_ATTRIBUTES = 2
export const DESTROY_WINDOW = 4
export const MAP_WINDOW = 8
export const CONFIGURE_WINDOW = 12
export const GET_GEOMETRY = 14
export const QUERY_TREE = 15
export const INTERN_ATOM = 16
export const CHANGE_PROPERTY = 18
export const DELETE_PROPERTY = 19
export const GET_PROPERTY = 20
export const SET_SELECTION_OWNER = 22
export const GET_SELECTION_OWNER = 23
export const CONVERT_SELECTION = 24
export const SEND_EVENT = 25
export const GRAB_POINTER = 26
export const UNGRAB_POINTER = 27
export const GET_WINDOW_ATTRIBUTES = 3
export const GET_INPUT_FOCUS = 43
export const PUT_IMAGE = 72
export const GET_IMAGE = 73
export const QUERY_EXTENSION = 98
export const GET_KEYBOARD_MAPPING = 101

export const WINDOW_META = {
  window: WINDOW,
  title: 'Terminal',
  class: ['xterm', 'XTerm'],
  geometry: { x: 0, y: 0, width: 16, height: 12, border: 0 },
  override_redirect: false,
  transient_for: null,
  wm_type: 'normal',
  size_hints: { min_w: 0, min_h: 0, max_w: 0, max_h: 0 },
  parent: null,
}

export const encoder = new TextEncoder()
export const decoder = new TextDecoder()
export const u32_at = (bytes, offset) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset, true)
export const u16_at = (bytes, offset) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(offset, true)
export const i16_at = (bytes, offset) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getInt16(offset, true)
export const i32_at = (bytes, offset) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getInt32(offset, true)
export const u32_bytes = (values) => {
  const out = new Uint8Array(values.length * 4)
  const view = new DataView(out.buffer)
  values.forEach((value, index) => view.setUint32(index * 4, value >>> 0, true))
  return out
}
export const concat = (parts) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}
export const reply = (data = 0, size = 32) => {
  const bytes = new Uint8Array(size)
  bytes[0] = 1
  bytes[1] = data
  return bytes
}
export const error_reply = () => {
  const bytes = new Uint8Array(32)
  bytes[0] = 0
  bytes[1] = 3
  return bytes
}

export const fake_shim = () => {
  const buffers = new Map()
  const mappings = new Map()
  let next_fd = 10
  let next_pointer = 1_000_000
  const mapping_of = (at) => {
    for (const [base, entry] of mappings) {
      if (at >= base && at < base + entry.size) return { base, entry }
    }
    return null
  }
  return {
    async memfd_create(name, size) {
      const fd = next_fd++
      buffers.set(fd, new Uint8Array(size))
      return fd
    },
    async mmap(size, prot, flags, fd) {
      const pointer = next_pointer
      next_pointer += size + 16
      mappings.set(pointer, { fd, size })
      return pointer
    },
    async munmap(pointer) {
      mappings.delete(pointer)
      return 0
    },
    async close(fd) {
      buffers.delete(fd)
      return 0
    },
    async ptr_offset(pointer, offset) {
      return pointer + offset
    },
    async write_bytes(at, bytes) {
      const found = mapping_of(at)
      if (found === null) return new Error('write outside a mapping')
      buffers.get(found.entry.fd).set(bytes, at - found.base)
      return bytes.length
    },
    async read_bytes(pointer, length) {
      const entry = mappings.get(pointer)
      if (entry === undefined) throw new Error('read from an unmapped pointer')
      return buffers.get(entry.fd).slice(0, length)
    },
  }
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export const wait_for = async (predicate, timeout_ms = 4000) => {
  const deadline = Date.now() + timeout_ms
  while (Date.now() < deadline) {
    if (await Promise.resolve(predicate())) return true
    await sleep(5)
  }
  return false
}

export const peer_config = (address, extra = {}) => ({
  address,
  token: TOKEN,
  allow_input: true,
  allow_clipboard: true,
  ...extra,
})

export const temp_root = async (label) => {
  const root = `/tmp/dm-mesh-e2e-${label}-${Date.now()}`
  await mkdir(root)
  return root
}

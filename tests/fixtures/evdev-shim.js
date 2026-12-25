// Fake libdominux shim and evdev nodes for the hotplug/resync tests.

import {
  EVIOCGABS,
  EVIOCGBIT,
  EVIOCGKEY,
  EVIOCGLED,
  EVIOCGNAME,
  EVIOCGPHYS,
  EVIOCGPROP,
  EVIOCGREP,
  EVIOCSLED,
  KEY_STATE_BYTES,
} from '../../src/backend/evdev_probe.js'
import { EV_ABS, EV_KEY, EV_REL, EV_REP } from '../../src/backend/evdev_events.js'
import { INPUT_ABSINFO, INPUT_EVENT } from '../../src/backend/structs_input.js'

export const set_bit = (bytes, bit) => {
  bytes[bit >> 3] |= 1 << (bit & 7)
  return bytes
}

const bits_of = (codes, size) => {
  const bytes = new Uint8Array(size)
  for (const code of codes) set_bit(bytes, code)
  return bytes
}

export const make_node = ({
  name = 'fake device',
  phys = '',
  key_cap = [],
  rel_cap = [],
  abs_cap = [],
  abs_ranges = {},
  props = [],
  key_state = [],
  rep = [],
  leds = 0,
  open_fail = false,
} = {}) => {
  const node = {
    name,
    phys,
    key_cap: bits_of(key_cap, KEY_STATE_BYTES),
    rel_cap: bits_of(rel_cap, 2),
    abs_cap: bits_of(abs_cap, 8),
    props: bits_of(props, 8),
    key_state: bits_of(key_state, KEY_STATE_BYTES),
    rep: bits_of(rep, 1),
    leds,
    abs_ranges,
    open_fail,
    fd: -1,
    events: [],
    read_errno: null,
    set_key_state(codes) {
      this.key_state = bits_of(codes, KEY_STATE_BYTES)
    },
    push(...events) {
      this.events.push(...events)
    },
  }
  return node
}

const encode_events = (events) => {
  const bytes = new Uint8Array(events.length * INPUT_EVENT.size)
  const view = new DataView(bytes.buffer)
  events.forEach((event, index) => {
    const base = index * INPUT_EVENT.size
    view.setBigInt64(base + INPUT_EVENT.sec, BigInt(event.sec ?? 0), true)
    view.setBigInt64(base + INPUT_EVENT.usec, BigInt(event.usec ?? 0), true)
    view.setUint16(base + INPUT_EVENT.type, event.type ?? 0, true)
    view.setUint16(base + INPUT_EVENT.code, event.code ?? 0, true)
    view.setInt32(base + INPUT_EVENT.value, event.value ?? 0, true)
  })
  return bytes
}

const absinfo_bytes = ({ value = 0, minimum = 0, maximum = 0, fuzz = 0, flat = 0, resolution = 0 }) => {
  const bytes = new Uint8Array(INPUT_ABSINFO.size)
  const view = new DataView(bytes.buffer)
  view.setInt32(INPUT_ABSINFO.value, value, true)
  view.setInt32(INPUT_ABSINFO.minimum, minimum, true)
  view.setInt32(INPUT_ABSINFO.maximum, maximum, true)
  view.setInt32(INPUT_ABSINFO.fuzz, fuzz, true)
  view.setInt32(INPUT_ABSINFO.flat, flat, true)
  view.setInt32(INPUT_ABSINFO.resolution, resolution, true)
  return bytes
}

const cstring_bytes = (text, size) => {
  const bytes = new Uint8Array(size)
  const encoded = new TextEncoder().encode(text ?? '')
  bytes.set(encoded.subarray(0, size - 1))
  return bytes
}

const u32_bytes = (values) => {
  const bytes = new Uint8Array(values.length * 4)
  const view = new DataView(bytes.buffer)
  values.forEach((value, index) => view.setUint32(index * 4, value, true))
  return bytes
}

export const make_shim = () => {
  const memory = new Map()
  const nodes = new Map()
  const openFds = new Map()
  const closed = []
  let next_ptr = 0x10000
  let next_fd = 100
  let current_errno = 11

  const alloc = async (size) => {
    const ptr = next_ptr
    next_ptr += Math.max(0x1000, size)
    memory.set(ptr, new Uint8Array(Math.max(size, 8)))
    return ptr
  }

  const free = async (ptr) => {
    memory.delete(ptr)
    return 0
  }

  const read_bytes = async (ptr, len) => {
    const slot = memory.get(ptr)
    if (!slot) return new Uint8Array(len)
    const out = new Uint8Array(len)
    out.set(slot.subarray(0, Math.min(len, slot.length)))
    return out
  }

  const write_bytes = async (ptr, bytes) => {
    const slot = memory.get(ptr)
    if (slot) slot.set(bytes.subarray(0, slot.length))
  }

  const ioctl = async (fd, request, ptr) => {
    const node = openFds.get(fd)
    if (!node) {
      current_errno = 9
      return -1
    }
    const slot = memory.get(ptr)
    const put = (bytes) => {
      if (slot) slot.set(bytes.subarray(0, slot.length))
      return 0
    }
    if (request === EVIOCGNAME(256)) return put(cstring_bytes(node.name, 256))
    if (request === EVIOCGPHYS(256)) return put(cstring_bytes(node.phys, 256))
    if (request === EVIOCGBIT(EV_KEY, KEY_STATE_BYTES)) return put(node.key_cap)
    if (request === EVIOCGBIT(EV_REL, 2)) return put(node.rel_cap)
    if (request === EVIOCGBIT(EV_ABS, 8)) return put(node.abs_cap)
    if (request === EVIOCGBIT(EV_REP, 1)) return put(node.rep)
    if (request === EVIOCGKEY(KEY_STATE_BYTES)) return put(node.key_state)
    if (request === EVIOCGPROP(8)) return put(node.props)
    if (request === EVIOCGLED(8)) return put(u32_bytes([node.leds]))
    if (request === EVIOCGREP) return put(u32_bytes([500, 30]))
    if (request === EVIOCSLED(8)) return 0
    for (let code = 0; code < 64; code++) {
      if (request !== EVIOCGABS(code)) continue
      const range = node.abs_ranges[code]
      if (range === undefined) {
        current_errno = 22
        return -1
      }
      return put(absinfo_bytes(range))
    }
    return 0
  }

  const open = async (path, flags, mode) => {
    const node = nodes.get(path)
    if (!node || node.open_fail === true) {
      current_errno = 13
      return -1
    }
    const fd = next_fd
    next_fd += 1
    node.fd = fd
    openFds.set(fd, node)
    return fd
  }

  const close = async (fd) => {
    const node = openFds.get(fd)
    if (node) node.fd = -1
    openFds.delete(fd)
    closed.push(fd)
    return 0
  }

  const read = async (fd, ptr, count) => {
    const node = openFds.get(fd)
    if (!node) {
      current_errno = 9
      return -1
    }
    if (node.read_errno !== null) {
      current_errno = node.read_errno
      return -1
    }
    if (node.events.length === 0) {
      current_errno = 11
      return -1
    }
    const limit = Math.max(1, Math.floor(count / INPUT_EVENT.size))
    const batch = node.events.splice(0, limit)
    const bytes = encode_events(batch)
    const slot = memory.get(ptr)
    if (slot) slot.set(bytes.subarray(0, slot.length))
    return bytes.length
  }

  const add_node = (path, node) => {
    nodes.set(path, node)
    return node
  }

  const remove_node = (path) => {
    nodes.delete(path)
  }

  return {
    openFds,
    closed,
    nodes,
    alloc,
    free,
    read_bytes,
    write_bytes,
    ioctl,
    open,
    close,
    read,
    errno: () => current_errno,
    add_node,
    remove_node,
  }
}

import { readDir, readFile } from 'rt:io'
import { as_empty_array, the_error } from '../async.js'
export const UDEV_DATA_DIR = '/run/udev/data',
  DEFAULT_SEAT = 'seat0',
  INPUT_SYSFS_DIR = '/sys/class/input',
  DRM_SYSFS_DIR = '/sys/class/drm'
export const NETLINK_KOBJECT_UEVENT = 15, DEFAULT_DEBOUNCE_MS = 200
const INPUT_PATH = /^\/dev\/input\/event\d+$/,
  CARD_PATH = /^\/dev\/dri\/card\d+$/,
  UDEV_FILE = /^[a-z]\d+:\d+$/i,
  EVENT_NAME = /^event\d+$/
const CARD_NAME = /^card\d+$/, DEVNUM_NAME = /^([cb])(\d+):(\d+)$/, HEX_PAIR = /^[0-9a-fA-F]{2}$/
const ESCAPES = Object.freeze({ n: '\n', r: '\r', t: '\t', '\\': '\\', ' ': ' ' })
const decoder = new TextDecoder()
const text_of = (value) => (typeof value === 'string' ? value.trim() : '')
const integer_or_null = (value) => {
  if (Number.isInteger(value) && value >= 0) return value
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) return Number(value.trim())
  return null
}
export const sorted_unique = (items) => [...new Set(items)].sort()
const name_of_entry = (entry) => (typeof entry === 'string' ? entry : entry?.name)
export const unescape_udev_value = (value) => {
  if (typeof value !== 'string') return ''
  let out = ''
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index]
    if (char !== '\\') {
      out += char
      continue
    }
    const next = value[index + 1]
    if (next === undefined) {
      out += char
      break
    }
    const hex = next === 'x' ? value.slice(index + 2, index + 4) : ''
    if (hex !== '' && HEX_PAIR.test(hex)) {
      out += String.fromCharCode(Number.parseInt(hex, 16))
      index += 3
    } else {
      out += ESCAPES[next] ?? next
      index += 1
    }
  }
  return out
}
export const parse_udev_data = (text) => {
  const props = {}
  if (text === null || text === undefined) return props
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim()
    if (line === '' || line.startsWith('#')) continue
    if (line.startsWith('E:')) {
      const cut = line.indexOf('=', 2)
      if (cut > 2) props[line.slice(2, cut)] = unescape_udev_value(line.slice(cut + 1))
    } else if (line.startsWith('N:') && line.length > 2) props.DEVNODE = unescape_udev_value(line.slice(2))
  }
  return props
}
export const device_kind = (path) => {
  if (typeof path !== 'string') return null
  return INPUT_PATH.test(path) ? 'input' : CARD_PATH.test(path) ? 'card' : null
}
export const id_input_properties = (props) =>
  Object.fromEntries(
    Object.entries(props).filter(([key]) => /^ID_INPUT(_|$)/.test(key))
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
  )
export const parse_devnum_name = (name) => {
  const match = typeof name === 'string' ? DEVNUM_NAME.exec(name.trim()) : null
  return match === null
    ? null
    : { type: match[1] === 'c' ? 'char' : 'block', major: Number(match[2]), minor: Number(match[3]) }
}
const devnode_of = (props) => {
  const direct = typeof props.DEVNAME === 'string' && props.DEVNAME !== '' ? props.DEVNAME : props.DEVNODE
  if (typeof direct !== 'string' || direct === '') return null
  return direct.startsWith('/') ? direct : `/dev/${direct}`
}
const name_of = (props) => {
  const name = text_of(props.NAME)
  return name !== '' ? name : text_of(props.ID_MODEL) !== '' ? text_of(props.ID_MODEL) : null
}
const seat_of = (props) => {
  const value = typeof props.ID_SEAT === 'string' ? props.ID_SEAT.trim() : ''
  return value === '' ? DEFAULT_SEAT : value
}
export const parse_udev_entry = (entry) => {
  const text = typeof entry === 'string' ? entry : entry?.text,
    props = parse_udev_data(text),
    path = devnode_of(props),
    kind = device_kind(path)
  if (kind === null) return null
  return {
    path,
    kind,
    seat: seat_of(props),
    name: name_of(props),
    devtype: text_of(props.DEVTYPE) || null,
    idPath: text_of(props.ID_PATH) || null,
    idInput: id_input_properties(props),
    major: integer_or_null(props.MAJOR),
    minor: integer_or_null(props.MINOR),
    properties: props,
  }
}
export const group_devices = (devices) => {
  const groups = new Map()
  for (const device of devices) {
    const group = groups.get(device.seat) ?? { cards: [], inputs: [], names: [] }
    if (device.kind === 'card') group.cards.push(device.path)
    if (device.kind === 'input') {
      group.inputs.push(device.path)
      if (device.name) group.names.push(device.name)
    }
    groups.set(device.seat, group)
  }
  return Object.fromEntries(
    [...groups.keys()].sort().map((seat) => [seat, {
      cards: sorted_unique(groups.get(seat).cards),
      inputs: sorted_unique(groups.get(seat).inputs),
      names: sorted_unique(groups.get(seat).names),
    }]),
  )
}
export const read_udev_data = async (io = {}, dir = UDEV_DATA_DIR) => {
  const list = io.readDir ?? readDir,
    read = io.readFile ?? readFile,
    entries = await Promise.resolve().then(() => list(dir)).catch(as_empty_array),
    out = []
  for (const entry of entries) {
    const name = name_of_entry(entry)
    if (!UDEV_FILE.test(name ?? '')) continue
    const text = await Promise.resolve().then(() => read(`${dir}/${name}`, { encoding: 'utf8' })).catch(the_error)
    if (!(text instanceof Error)) out.push({ name, text })
  }
  return out
}
const read_sysfs_text = async (io, path) => {
  const read = io.readFile ?? readFile,
    text = await Promise.resolve().then(() => read(path, { encoding: 'utf8' })).catch(the_error)
  if (text instanceof Error) return null
  const value = String(text).trim()
  return value === '' ? null : value
}
export const read_sysfs_inputs = async (io = {}) => {
  const list = io.readDir ?? readDir,
    entries = await Promise.resolve().then(() => list(INPUT_SYSFS_DIR)).catch(as_empty_array),
    out = []
  for (const entry of entries) {
    const name = name_of_entry(entry)
    if (!EVENT_NAME.test(name ?? '')) continue
    out.push({ path: `/dev/input/${name}`, name: await read_sysfs_text(io, `${INPUT_SYSFS_DIR}/${name}/device/name`) })
  }
  return out.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))
}
export const read_sysfs_cards = async (io = {}) => {
  const list = io.readDir ?? readDir,
    entries = await Promise.resolve().then(() => list(DRM_SYSFS_DIR)).catch(as_empty_array)
  return entries.map(name_of_entry).filter((name) => CARD_NAME.test(name ?? ''))
    .sort((left, right) => Number(left.slice(4)) - Number(right.slice(4)))
    .map((name) => ({ path: `/dev/dri/${name}` }))
}
export const read_sysfs_devices = async (io = {}) => ({
  inputs: await read_sysfs_inputs(io),
  cards: await read_sysfs_cards(io),
})
const decode_text = (message) => {
  if (typeof message === 'string') return message
  if (message instanceof Uint8Array) return decoder.decode(message)
  if (message instanceof ArrayBuffer) return decoder.decode(new Uint8Array(message))
  return null
}
export const decode_uevent = (message) => {
  const text = decode_text(message)
  if (text === null) return new Error('uevent: message must be bytes or a string')
  if (text === '') return new Error('uevent: message is empty')
  const props = {}
  let header = null
  let tokens = 0
  for (const token of text.split('\0')) {
    if (token === '') continue
    tokens += 1
    const cut = token.indexOf('=')
    if (cut > 0) {
      props[token.slice(0, cut)] = token.slice(cut + 1)
      continue
    }
    const at = token.indexOf('@')
    if (at > 0) header = { action: token.slice(0, at), devpath: token.slice(at + 1) }
  }
  if (tokens === 0) return new Error('uevent: message is empty')
  return {
    action: props.ACTION ?? header?.action ?? null,
    subsystem: props.SUBSYSTEM ?? null,
    devpath: props.DEVPATH ?? header?.devpath ?? null,
    seqnum: integer_or_null(props.SEQNUM),
    devname: props.DEVNAME ?? null,
    devtype: props.DEVTYPE ?? null,
    major: integer_or_null(props.MAJOR),
    minor: integer_or_null(props.MINOR),
    properties: props,
  }
}
export const uevent_key = (event) => {
  const props = event?.properties ?? {}, direct = event?.devpath ?? props.DEVPATH ?? event?.devname ?? props.DEVNAME
  return direct ?? `${event?.subsystem ?? ''}:${event?.action ?? ''}`
}
export const create_uevent_debouncer = (options = {}) => {
  const window_ms = Number.isInteger(options.window_ms) && options.window_ms >= 0
    ? options.window_ms
    : DEFAULT_DEBOUNCE_MS
  const clock = typeof options.now === 'function' ? options.now : Date.now,
    key_of = typeof options.key_of === 'function' ? options.key_of : uevent_key
  const entries = new Map()
  const push = (event, at = clock()) => {
    const key = key_of(event), existing = entries.get(key)
    if (existing !== undefined) {
      existing.event = event
      existing.lastAt = at
      return existing
    }
    const entry = { key, event, firstAt: at, lastAt: at, dueAt: at + window_ms }
    entries.set(key, entry)
    return entry
  }
  const pending = (at = clock()) =>
    [...entries.values()].map((entry) => ({ ...entry, remainingMs: Math.max(0, entry.dueAt - at) }))
  const flush = (at = clock()) => {
    const due = [...entries.values()].filter((entry) => at >= entry.dueAt)
    for (const entry of due) entries.delete(entry.key)
    return due
      .sort((left, right) => left.dueAt - right.dueAt || (left.key < right.key ? -1 : left.key > right.key ? 1 : 0))
      .map((entry) => entry.event)
  }
  return { window_ms, push, flush, pending, clear: () => entries.clear(), size: () => entries.size }
}

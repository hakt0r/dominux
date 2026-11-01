// XInputExtension 2.4 — XI1/XI2 devices, selections and the XI2 event path.

import {
  XINPUT,
  XINPUT_EVENT,
  XINPUT_CLASS,
  XINPUT_ERROR,
  XINPUT_HIERARCHY,
  XI2_EVENT_MASK,
} from '../protocol/xinput.js'
import { ERROR } from '../protocol/opcodes.js'
import { generic_event } from '../protocol/events.js'
import { device_by_id, pointer_window, set_focus, sync_pointer_cursor, warp, keyboard_mods } from '../server/input.js'
import { absolute_position } from '../server/windows.js'
import { active_keyboard, active_pointer, grab_keyboard, grab_pointer, ungrab_keyboard, ungrab_pointer } from '../server/grabs.js'
import { KEYCODE_MAX, KEYCODE_MIN, TABLE } from '../server/keymap.js'

const BAD_DEVICE = XINPUT_ERROR.BadDevice
const bad_device = (ctx, id) => ctx.error(ctx.extension.firstError + BAD_DEVICE, id)
const SERVER_MAJOR = 2
const SERVER_MINOR = 4
const ALL_DEVICES = 0
const BUTTONS = 5
const LEGACY = Object.freeze({
  ListDeviceProperties: 36,
  ChangeDeviceProperty: 37,
  DeleteDeviceProperty: 38,
  GetDeviceProperty: 39,
})

export const extension = {
  name: 'XInputExtension',
  handle(ctx) {
    ctx.state.xiDeliver = (event) => deliver_xi2(ctx.state, event)
    const r = ctx.req.r
    switch (ctx.req.data) {
      case XINPUT.GetExtensionVersion: return extension_version(ctx)
      case XINPUT.ListInputDevices: return list_devices(ctx)
      case XINPUT.OpenDevice: return device_request(ctx, r, true)
      case XINPUT.CloseDevice: return device_request(ctx, r, false)
      case XINPUT.XIQueryPointer: return query_pointer(ctx, r)
      case XINPUT.XIWarpPointer: return warp_pointer(ctx, r)
      case XINPUT.XIChangeCursor: return change_cursor(ctx, r)
      case XINPUT.XIChangeHierarchy: return change_hierarchy(ctx, r)
      case XINPUT.XISetClientPointer: return set_client_pointer(ctx, r)
      case XINPUT.XIGetClientPointer: return get_client_pointer(ctx, r)
      case XINPUT.XISelectEvents: return select_events(ctx, r)
      case XINPUT.XIQueryVersion: return query_version(ctx, r)
      case XINPUT.XIQueryDevice: return query_device(ctx, r)
      case XINPUT.XISetFocus: return set_focus_device(ctx, r)
      case XINPUT.XIGetFocus: return get_focus(ctx, r)
      case XINPUT.XIGrabDevice: return grab_device(ctx, r)
      case XINPUT.XIUngrabDevice: return ungrab_device(ctx, r)
      case XINPUT.XIAllowEvents: return allow_events(ctx, r)
      case XINPUT.XIPassiveGrabDevice: return passive_grab(ctx, r)
      case XINPUT.XIPassiveUngrabDevice: return passive_ungrab(ctx, r)
      case XINPUT.XIListProperties: return list_properties(ctx, r)
      case XINPUT.XIChangeProperty: return change_property(ctx, r)
      case XINPUT.XIDeleteProperty: return delete_property(ctx, r)
      case XINPUT.XIGetProperty: return get_property(ctx, r)
      case XINPUT.XIGetSelectedEvents: return get_selected_events(ctx, r)
      case LEGACY.ListDeviceProperties: return legacy_list_properties(ctx, r)
      case LEGACY.ChangeDeviceProperty: return legacy_change_property(ctx, r)
      case LEGACY.DeleteDeviceProperty: return legacy_delete_property(ctx, r)
      case LEGACY.GetDeviceProperty: return legacy_get_property(ctx, r)
      default: return ctx.bad()
    }
  },
}

const extension_version = (ctx) =>
  ctx.reply(XINPUT.GetExtensionVersion, (w) => w.u16(SERVER_MAJOR).u16(SERVER_MINOR).u8(1).pad(3))

const query_version = (ctx, r) => {
  r.u16()
  const client_minor = r.u16()
  return ctx.reply(XINPUT.XIQueryVersion, (w) => w.u16(SERVER_MAJOR).u16(Math.min(client_minor, SERVER_MINOR)))
}
const legacy_use_of = (device) => {
  if (device.use === 'master') return device.type === 'keyboard' ? 1 : 0
  return device.type === 'keyboard' ? 3 : 2
}
const legacy_type_of = (ctx, device) =>
  ctx.atom(device.type === 'keyboard' ? 'KEYBOARD' : device.type === 'tablet' ? 'TABLET' : 'MOUSE')
const legacy_class_count = (device) => (device.type === 'keyboard' ? 1 : 2)
const write_legacy_key = (w) => {
  const count = TABLE.size
  w.u8(0).u8(8).u8(KEYCODE_MIN).u8(KEYCODE_MAX).u16(count).pad(2)
}
const write_legacy_button = (w, device) => w.u8(1).u8(4).u16(device.buttons ?? BUTTONS)
const write_legacy_valuator = (w, state) => {
  w.u8(2).u8(32).u8(2).u8(0).u32(0)
  w.u32(1).i32(0).i32(state.screen.width)
  w.u32(1).i32(0).i32(state.screen.height)
}
const write_legacy_classes = (w, state, device) => {
  if (device.type === 'keyboard') return write_legacy_key(w)
  write_legacy_button(w, device)
  write_legacy_valuator(w, state)
}
const LIST_DEVICES_REPLY_TYPE = 2
const list_devices = (ctx) => {
  const devices = ctx.state.input.devices
  return ctx.reply(LIST_DEVICES_REPLY_TYPE, (w) => {
    w.u8(devices.length).pad(23)
    for (const device of devices)
      w.u32(legacy_type_of(ctx, device)).u8(device.id).u8(legacy_class_count(device)).u8(legacy_use_of(device)).u8(0)
    for (const device of devices) write_legacy_classes(w, ctx.state, device)
    for (const device of devices) w.u8(device.name.length).string8(device.name)
    w.u8(0)
  })
}
const device_request = (ctx, r, reply) => {
  const id = r.u8()
  r.pad(1)
  if (device_by_id(ctx.state, id) === null) return bad_device(ctx, id)
  return reply ? ctx.reply(XINPUT.OpenDevice) : null
}
const use_of = (device) => {
  if (device.use === 'master') return device.type === 'keyboard' ? 2 : 1
  return device.type === 'keyboard' ? 4 : 3
}
const paired_master = (state, device) =>
  state.input.devices.find((other) => other.use === 'master' && other.type !== device.type)
const attachment_of = (state, device) =>
  device.use === 'master' ? paired_master(state, device)?.id ?? 0 : device.attachment ?? 0
const fp1616 = (w, value) => w.i32(Math.round(value * 65536))
const fp3232 = (w, value) => {
  const integral = Math.trunc(value)
  w.i32(integral).u32(Math.round((value - integral) * 0x100000000) >>> 0)
}
const write_key_class = (w) => {
  const codes = [...TABLE.keys()].sort((left, right) => left - right)
  w.u16(XINPUT_CLASS.Key).u16(2 + codes.length).u16(0).u16(codes.length)
  for (const code of codes) w.u32(code)
}
const write_button_class = (w, device) => {
  const count = device.buttons ?? BUTTONS
  const words = Math.ceil(count / 32)
  w.u16(XINPUT_CLASS.Button).u16(2 + words + count).u16(0).u16(count)
  for (let i = 0; i < words; i++) w.u32(0)
  for (let i = 0; i < count; i++) w.u32(0)
}
const write_valuator_class = (w, state, device, number) => {
  const vertical = number === 1
  const maximum = vertical ? state.screen.height : state.screen.width
  const value = vertical ? state.input.pointer.y : state.input.pointer.x
  w.u16(XINPUT_CLASS.Valuator).u16(11).u16(0).u16(number)
  w.u32(0)
  fp3232(w, 0)
  fp3232(w, maximum)
  fp3232(w, value)
  w.u32(1).u8(1).u8(0).u16(0)
}
const write_scroll_class = (w, number, scrollType) => {
  w.u16(XINPUT_CLASS.Scroll).u16(6).u16(0).u16(number)
  w.u16(scrollType).u16(0)
  w.u32(0)
  fp3232(w, 1)
}
const write_device = (w, state, device) => {
  const name = device.name ?? ''
  const classes = device.type === 'keyboard' ? 1 : 5
  w.u16(device.id).u16(use_of(device)).u16(attachment_of(state, device))
  w.u16(classes).u16(name.length).u8(device.enabled === false ? 0 : 1).u8(0)
  w.string8(name)
  w.align()
  if (device.type === 'keyboard') return write_key_class(w)
  write_button_class(w, device)
  write_valuator_class(w, state, device, 0)
  write_valuator_class(w, state, device, 1)
  write_scroll_class(w, 0, 1)
  write_scroll_class(w, 1, 2)
}
const ALL_MASTER = 1
const masters = (device) => device.use === 'master'
const selected_devices = (state, requested) => {
  if (requested === ALL_DEVICES) return state.input.devices
  if (requested === ALL_MASTER) return state.input.devices.filter(masters)
  return state.input.devices.filter((device) => device.id === requested)
}
const query_device = (ctx, r) => {
  const requested = r.u16()
  r.pad(2)
  const devices = selected_devices(ctx.state, requested)
  return ctx.reply(XINPUT.XIQueryDevice, (w) => {
    w.u16(devices.length).pad(22)
    for (const device of devices) write_device(w, ctx.state, device)
  })
}
const read_mask = (r) => {
  const deviceid = r.u16()
  const length = r.u16()
  const words = new Uint32Array(length)
  for (let i = 0; i < length; i++) words[i] = r.u32()
  return { deviceid, words }
}
const set_mask = (masks, { deviceid, words }) => {
  if (words.length === 0) masks.delete(deviceid)
  else masks.set(deviceid, words)
}
// XISelectEvents replaces the mask of each listed device, not the client's
// whole selection: GTK4 selects button events on the master devices and
// device/hierarchy changes on all devices in two separate requests, and both
// must survive.
const select_events = (ctx, r) => {
  const window = r.u32()
  const count = r.u16()
  r.pad(2)
  if (count === 0) return ctx.error(ERROR.Value)
  const selections = ctx.state.xiSelections ?? (ctx.state.xiSelections = new Map())
  const key = `${ctx.client.id}:${window}`
  const masks = selections.get(key) ?? new Map()
  for (let i = 0; i < count; i++) set_mask(masks, read_mask(r))
  if (masks.size === 0) selections.delete(key)
  else selections.set(key, masks)
  return null
}
const query_pointer = (ctx, r) => {
  const window = ctx.res(r.u32(), 'window')
  r.u16()
  r.u16()
  const state = ctx.state
  const pointer = state.input.pointer
  const winX = pointer.x - (window?.x ?? 0)
  const winY = pointer.y - (window?.y ?? 0)
  const mods = keyboard_mods(state)
  return ctx.reply(XINPUT.XIQueryPointer, (w) => {
    w.u32(state.screen.root).u32(0)
    fp1616(w, pointer.x)
    fp1616(w, pointer.y)
    fp1616(w, winX)
    fp1616(w, winY)
    w.u8(1).u8(0).u16(1)
    write_mods(w, mods)
    w.u32(pointer.buttons)
  })
}
const warp_pointer = (ctx, r) => {
  r.skip(20)
  const dstX = Math.round(r.i32() / 65536)
  const dstY = Math.round(r.i32() / 65536)
  const deviceid = r.u16()
  r.pad(2)
  if (device_by_id(ctx.state, deviceid) === null) return ctx.error(BAD_DEVICE, deviceid)
  warp(ctx.state, dstX, dstY)
  return null
}
const change_cursor = (ctx, r) => {
  const window = r.u32()
  const cursor = r.u32()
  const deviceid = r.u16()
  r.pad(2)
  ctx.state.xiCursor = { window, cursor, deviceid }
  return null
}
const change_hierarchy = (ctx, r) => {
  const count = r.u16()
  r.pad(2)
  let error = null
  for (let i = 0; i < count && error === null; i++) {
    const start = r.position
    const type = r.u16()
    const length = r.u16()
    const end = start + length * 4
    if (length < 1 || end > r.length) return ctx.error(ERROR.Value, type)
    if (type === XINPUT_HIERARCHY.AddMaster) error = add_master_change(ctx, r)
    else if (type === XINPUT_HIERARCHY.RemoveMaster) error = remove_master_change(ctx, r)
    else if (type === XINPUT_HIERARCHY.AttachSlave) error = attach_slave_change(ctx, r)
    else if (type === XINPUT_HIERARCHY.DetachSlave) error = detach_slave_change(ctx, r)
    else error = ctx.error(ERROR.Value, type)
    r.position = end
  }
  return error
}

const CORE_MASTER = Object.freeze({ pointer: 2, keyboard: 3 })

const next_device_id = (state) => {
  let id = 6
  while (device_by_id(state, id) !== null) id += 1
  return id
}

const create_master = (state, name, type, enabled) => {
  const id = next_device_id(state)
  const device = { id, name, use: 'master', type, attachment: 0, enabled }
  if (type === 'pointer') Object.assign(device, { buttons: BUTTONS, axes: 2, scroll: true })
  state.input.devices.push(device)
}

const add_master_change = (ctx, r) => {
  const nameLength = r.u16()
  r.u8()
  const enabled = r.u8() !== 0
  if (nameLength === 0) return ctx.error(ERROR.Value, XINPUT_HIERARCHY.AddMaster)
  const name = r.string8(nameLength)
  create_master(ctx.state, name, 'pointer', enabled)
  create_master(ctx.state, name, 'keyboard', enabled)
  return null
}

const detach_slaves = (state, masterId, returnMode, target) => {
  for (const device of state.input.devices) {
    if (device.use !== 'slave' || device.attachment !== masterId) continue
    const destination = returnMode === XINPUT_HIERARCHY.AttachToMaster ? device_by_id(state, target) : null
    device.attachment = destination !== null && destination.use === 'master' && destination.type === device.type
      ? target
      : 0
  }
}

const remove_master_change = (ctx, r) => {
  const id = r.u16()
  const returnMode = r.u16()
  const target = r.u16()
  const device = device_by_id(ctx.state, id)
  if (device === null || device.use !== 'master') return bad_device(ctx, id)
  if (id === CORE_MASTER[device.type]) return bad_device(ctx, id)
  if (returnMode !== XINPUT_HIERARCHY.AttachToMaster && returnMode !== XINPUT_HIERARCHY.Floating) {
    return ctx.error(ERROR.Value, returnMode)
  }
  detach_slaves(ctx.state, id, returnMode, target)
  ctx.state.input.devices = ctx.state.input.devices.filter((other) => other !== device)
  return null
}

const attach_slave_change = (ctx, r) => {
  const id = r.u16()
  const masterId = r.u16()
  const slave = device_by_id(ctx.state, id)
  const master = device_by_id(ctx.state, masterId)
  if (slave === null || slave.use !== 'slave') return bad_device(ctx, id)
  if (master === null || master.use !== 'master') return bad_device(ctx, masterId)
  if (slave.type !== master.type) return ctx.error(ERROR.Match, id)
  slave.attachment = masterId
  return null
}

const detach_slave_change = (ctx, r) => {
  const id = r.u16()
  r.pad(2)
  const slave = device_by_id(ctx.state, id)
  if (slave === null || slave.use !== 'slave') return bad_device(ctx, id)
  slave.attachment = 0
  return null
}
const set_client_pointer = (ctx, r) => {
  r.u32()
  const deviceid = r.u16()
  r.pad(2)
  const table = ctx.state.clientPointer ?? (ctx.state.clientPointer = new Map())
  table.set(ctx.client.id, deviceid)
  return null
}
const get_client_pointer = (ctx, r) => { r.u32(); const table = ctx.state.clientPointer ?? new Map(); return ctx.reply(XINPUT.XIGetClientPointer, (w) => w.u32(table.get(ctx.client.id) ?? 2)) }
const set_focus_device = (ctx, r) => { const focus = r.u32(); r.skip(8); set_focus(ctx.state, focus); return null }
const get_focus = (ctx, r) => { r.skip(4); return ctx.reply(XINPUT.XIGetFocus, (w) => w.u32(ctx.state.input.keyboard.focus)) }
const grab_device = (ctx, r) => {
  const window = r.u32()
  const time = r.u32()
  const cursor = r.u32()
  const deviceid = r.u16()
  const grabMode = r.u8()
  const pairedMode = r.u8()
  const ownerEvents = r.u8()
  r.pad(1)
  const maskLen = r.u16()
  for (let i = 0; i < maskLen; i++) r.u32()
  const device = device_by_id(ctx.state, deviceid)
  if (device === null) return bad_device(ctx, deviceid)
  const status = device.type === 'keyboard'
    ? grab_keyboard(ctx.state, { client: ctx.client, window, ownerEvents, pointerMode: grabMode, keyboardMode: pairedMode, time })
    : grab_pointer(ctx.state, {
      client: ctx.client, window, ownerEvents, eventMask: 0, pointerMode: grabMode, keyboardMode: pairedMode,
      confineTo: 0, cursor, time,
    })
  if (device.type !== 'keyboard') sync_pointer_cursor(ctx.state)
  return ctx.reply(XINPUT.XIGrabDevice, (w) => w.u8(status).pad(23))
}
const ungrab_device = (ctx, r) => {
  const time = r.u32()
  const deviceid = r.u16()
  r.pad(2)
  const device = device_by_id(ctx.state, deviceid)
  if (device === null) return bad_device(ctx, deviceid)
  if (device.type === 'keyboard') ungrab_keyboard(ctx.state, { client: ctx.client, time })
  else {
    ungrab_pointer(ctx.state, { client: ctx.client, time })
    sync_pointer_cursor(ctx.state)
  }
  return null
}
const allow_events = (ctx, r) => { r.skip(12); return null }
const passive_grab = (ctx, r) => {
  const deviceid = r.u16()
  r.pad(2)
  r.skip(12)
  const detail = r.i32()
  const numModifiers = r.u16(); const maskLen = r.u16()
  const grabMode = r.u8(); const pairedMode = r.u8(); const ownerEvents = r.u8()
  r.pad(1)
  for (let i = 0; i < maskLen; i++) r.u32()
  const modifiers = []
  for (let i = 0; i < numModifiers; i++) modifiers.push(r.u32())
  ctx.state.xiPassiveGrab = { deviceid, detail, modifiers, grabMode, pairedMode, ownerEvents }
  return ctx.reply(XINPUT.XIPassiveGrabDevice, (w) => {
    w.u16(numModifiers).pad(22)
    for (const modifier of modifiers) w.u32(modifier)
  })
}
const passive_ungrab = (ctx, r) => { r.skip(4); r.skip(8); r.i32(); const n = r.u16(); r.pad(2); for (let i = 0; i < n; i++) r.u32(); ctx.state.xiPassiveGrab = null; return null }
const properties_of = (device) => device.properties ?? (device.properties = new Map())
const list_properties = (ctx, r) => {
  const deviceid = r.u16()
  r.pad(2)
  const device = device_by_id(ctx.state, deviceid)
  if (device === null) return ctx.error(BAD_DEVICE, deviceid)
  const atoms = [...properties_of(device).keys()]
  return ctx.reply(XINPUT.XIListProperties, (w) => {
    w.u16(atoms.length).pad(22)
    for (const atom of atoms) w.u32(atom)
  })
}
const read_change = (r) => {
  const deviceid = r.u16()
  const mode = r.u8()
  const format = r.u8()
  const property = r.u32()
  const type = r.u32()
  const numItems = r.u32()
  const data = r.take(Math.ceil((numItems * format) / 8))
  r.align()
  return { deviceid, mode, format, property, type, data }
}
const change_property = (ctx, r) => {
  const change = read_change(r)
  const device = device_by_id(ctx.state, change.deviceid)
  if (device === null) return ctx.error(BAD_DEVICE, change.deviceid)
  store_property(device, change)
  return null
}
const delete_property = (ctx, r) => {
  const deviceid = r.u16()
  r.pad(2)
  const property = r.u32()
  const device = device_by_id(ctx.state, deviceid)
  if (device === null) return ctx.error(BAD_DEVICE, deviceid)
  properties_of(device).delete(property)
  return null
}
const property_slice = (value, offset, length) => {
  const data = value?.data ?? new Uint8Array(0)
  const unit = Math.max(1, (value?.format ?? 8) / 8)
  const start = Math.min(data.length, offset * unit)
  const end = length === 0 ? data.length : Math.min(data.length, start + length * unit)
  return { data, unit, slice: data.subarray(start, end), after: Math.max(0, data.length - end) }
}
const write_property = (w, value, offset, length) => {
  const { unit, slice, after } = property_slice(value, offset, length)
  w.u32(value?.type ?? 0).u32(after).u32(slice.length / unit)
  w.u8(value?.format ?? 0).u8(0).u16(0).u32(0).u32(0)
  w.bytes(slice)
}
const read_query = (r) => {
  const deviceid = r.u16()
  r.skip(2)
  const property = r.u32()
  r.u32()
  const offset = r.u32()
  const length = r.u32()
  return { deviceid, property, offset, length }
}
const get_property = (ctx, r) => {
  const query = read_query(r)
  const device = device_by_id(ctx.state, query.deviceid)
  if (device === null) return ctx.error(BAD_DEVICE, query.deviceid)
  const value = properties_of(device).get(query.property) ?? null
  return ctx.reply(XINPUT.XIGetProperty, (w) => write_property(w, value, query.offset, query.length))
}
const legacy_list_properties = (ctx, r) => {
  const deviceid = r.u8()
  r.pad(3)
  const device = device_by_id(ctx.state, deviceid)
  if (device === null) return ctx.error(BAD_DEVICE, deviceid)
  const atoms = [...properties_of(device).keys()]
  return ctx.reply(LEGACY.ListDeviceProperties, (w) => {
    w.u16(atoms.length).pad(22)
    for (const atom of atoms) w.u32(atom)
  })
}
const legacy_change_property = (ctx, r) => {
  const property = r.u32()
  const type = r.u32()
  const deviceid = r.u8()
  const format = r.u8()
  const mode = r.u8()
  r.pad(1)
  const numItems = r.u32()
  const data = r.take(Math.ceil((numItems * format) / 8))
  r.align()
  const device = device_by_id(ctx.state, deviceid)
  if (device === null) return ctx.error(BAD_DEVICE, deviceid)
  store_property(device, { property, type, format, mode, data })
  return null
}
const legacy_delete_property = (ctx, r) => {
  const property = r.u32()
  const deviceid = r.u8()
  r.pad(3)
  const device = device_by_id(ctx.state, deviceid)
  if (device === null) return ctx.error(BAD_DEVICE, deviceid)
  properties_of(device).delete(property)
  return null
}
const legacy_get_property = (ctx, r) => {
  const property = r.u32()
  r.u32()
  const offset = r.u32()
  const length = r.u32()
  const deviceid = r.u8()
  const remove = r.u8()
  r.pad(2)
  const device = device_by_id(ctx.state, deviceid)
  if (device === null) return ctx.error(BAD_DEVICE, deviceid)
  const value = properties_of(device).get(property) ?? null
  if (remove === 1 && value !== null) properties_of(device).delete(property)
  return ctx.reply(LEGACY.GetDeviceProperty, (w) => {
    const { unit, slice, after } = property_slice(value, offset, length)
    w.u32(value?.type ?? 0).u32(after).u32(slice.length / unit)
    w.u8(value?.format ?? 0).u8(deviceid).pad(10)
    w.bytes(slice)
  })
}
const store_property = (device, { property, type, format, mode, data }) => {
  const store = properties_of(device)
  if (type === 0) store.delete(property)
  else store.set(property, { type, format, mode, data: new Uint8Array(data) })
}
const get_selected_events = (ctx, r) => {
  const window = r.u32()
  const masks = (ctx.state.xiSelections ?? new Map()).get(`${ctx.client.id}:${window}`) ?? new Map()
  return ctx.reply(XINPUT.XIGetSelectedEvents, (w) => {
    w.u16(masks.size).pad(22)
    for (const [deviceid, words] of [...masks].sort(([left], [right]) => left - right)) {
      w.u16(deviceid).u16(words.length)
      for (const word of words) w.u32(word)
    }
  })
}
const describe_event = (event) => {
  if (event.type === 'motion') return { bit: 1 << 6, type: XINPUT_EVENT.Motion, raw: 1 << 17, rawType: XINPUT_EVENT.RawMotion }
  if (event.type === 'button' && event.pressed) return { bit: 1 << 4, type: XINPUT_EVENT.ButtonPress, raw: 1 << 15, rawType: XINPUT_EVENT.RawButtonPress }
  if (event.type === 'button') return { bit: 1 << 5, type: XINPUT_EVENT.ButtonRelease, raw: 1 << 16, rawType: XINPUT_EVENT.RawButtonRelease }
  if (event.type === 'key' && event.pressed) return { bit: 1 << 2, type: XINPUT_EVENT.KeyPress, raw: 1 << 13, rawType: XINPUT_EVENT.RawKeyPress }
  if (event.type === 'key') return { bit: 1 << 3, type: XINPUT_EVENT.KeyRelease, raw: 1 << 14, rawType: XINPUT_EVENT.RawKeyRelease }
  return null
}
const focus_window = (state) => {
  const focus = state.input.keyboard.focus
  return focus === 1 ? pointer_window(state) : focus === 0 ? null : state.resources.get(focus) ?? null
}
const chain_of = (state, window) => {
  const chain = []
  for (let current = window; current != null; current = current.parent === 0 ? null : state.resources.get(current.parent)) chain.push(current)
  return chain
}
const has_event = (masks, bit) => [...masks.values()].some((words) => words.length > 0 && (words[0] & bit) !== 0)
const write_mods = (w, mods) => {
  w.u32(mods.base).u32(mods.latched).u32(mods.locked).u32(mods.effective)
  w.u8(mods.group).u8(0).u8(0).u8(mods.group)
}
const event_detail = (event) => event.type === 'key' ? event.keycode : event.type === 'button' ? event.button : 0
const device_event_body = (state, event, window, mods) => (w) => {
  const pointer = state.input.pointer
  const x = event.x ?? pointer.x
  const y = event.y ?? pointer.y
  const origin = absolute_position(state, window)
  const winX = x - origin.x
  const winY = y - origin.y
  const motion = event.type === 'motion'
  const buttons = event.type === 'key' ? 0 : 1
  w.patch_u16(10, event.deviceid ?? (event.type === 'key' ? 3 : 2))
  w.patch_u32(12, event.time ?? state.time)
  w.patch_u32(16, event_detail(event))
  w.patch_u32(20, state.screen.root)
  w.patch_u32(24, window.id)
  w.patch_u32(28, 0)
  fp1616(w, x)
  fp1616(w, y)
  fp1616(w, winX)
  fp1616(w, winY)
  const sourceid = event.sourceid ?? (event.type === 'key' ? 5 : 4)
  w.u16(buttons).u16(motion ? 1 : 0).u16(sourceid).u16(0)
  w.u32(0)
  write_mods(w, mods)
  if (buttons === 1) w.u32(pointer.buttons)
  if (motion) {
    w.u32(0x3)
    fp3232(w, winX)
    fp3232(w, winY)
  }
}
const raw_event_body = (state, event) => (w) => {
  const motion = event.type === 'motion'
  w.patch_u16(10, event.deviceid ?? (event.type === 'key' ? 3 : 2))
  w.patch_u32(12, event.time ?? state.time)
  w.patch_u32(16, event.type === 'key' ? event.keycode : event.button ?? 0)
  w.patch_u16(20, event.sourceid ?? (event.type === 'key' ? 5 : 4))
  w.patch_u16(22, motion ? 1 : 0).patch_u32(24, 0).patch_u32(28, 0)
  if (!motion) return
  const x = event.x ?? state.input.pointer.x
  const y = event.y ?? state.input.pointer.y
  w.u32(0x3)
  fp3232(w, x)
  fp3232(w, y)
  fp3232(w, x)
  fp3232(w, y)
}
// A grab owns the device: the grab client is the only audience until it ends,
// even for toolkits that only select the XI2 event masks. owner-events only
// redirects to the focus when that focus already belongs to the grab client.
const grab_target = (state, event, focus) => {
  const grab = event.type === 'key' ? active_keyboard(state) : active_pointer(state)
  if (grab === null) return null
  if (grab.ownerEvents === true && focus !== null && focus.owner === grab.client.id) return null
  return state.resources.get(grab.window) ?? null
}

const enter_body = (state, event, window, entered, mods) => (w) => {
  const pointer = state.input.pointer
  const origin = absolute_position(state, window)
  w.patch_u16(10, event.deviceid ?? 2)
  w.patch_u32(12, event.time ?? state.time)
  w.patch_u16(16, event.sourceid ?? 4)
  w.patch_u16(18, entered ? 0 : 3 << 8)
  w.patch_u32(20, state.screen.root)
  w.patch_u32(24, window.id)
  w.patch_u32(28, 0)
  fp1616(w, pointer.x)
  fp1616(w, pointer.y)
  fp1616(w, pointer.x - origin.x)
  fp1616(w, pointer.y - origin.y)
  w.u8(1).u8(entered ? 1 : 0).u16(1)
  write_mods(w, mods)
  w.u32(pointer.buttons)
}

const dispatch_xi = (state, target, bit, eventType, format) => {
  const entry = state.byName?.get('XInputExtension')
  if (entry === undefined) return
  const chain = chain_of(state, target)
  const mods = keyboard_mods(state)
  for (const client of state.clients) {
    if (client.closed) continue
    for (const window of chain) {
      const masks = state.xiSelections.get(`${client.id}:${window.id}`)
      if (masks === undefined || !has_event(masks, bit)) continue
      client.out.push(generic_event(client.sequence & 0xffff,
        { extension: entry.major, eventType, body: format(window, mods) }, client.little))
      break
    }
  }
}

// GTK4 tracks the pointer's surface from XI2 Enter/Leave, not from core events;
// without them a click reaches GDK but no widget under the pointer is picked.
const sync_pointer_boundary = (state, event) => {
  const current = pointer_window(state)
  const previous = state.xiPointerWindow == null ? null : state.resources.get(state.xiPointerWindow) ?? null
  if ((previous?.id ?? null) === (current?.id ?? null)) return
  if (previous !== null) {
    dispatch_xi(state, previous, XI2_EVENT_MASK.Leave, XINPUT_EVENT.Leave,
      (window, mods) => enter_body(state, event, window, false, mods))
  }
  if (current !== null) {
    dispatch_xi(state, current, XI2_EVENT_MASK.Enter, XINPUT_EVENT.Enter,
      (window, mods) => enter_body(state, event, window, true, mods))
  }
  state.xiPointerWindow = current?.id ?? null
}

export const deliver_xi2 = (state, event) => {
  const entry = state.byName?.get('XInputExtension')
  const selections = state.xiSelections
  const kind = describe_event(event)
  if (entry === undefined || selections === undefined || kind === null) return
  if (event.type === 'motion' || event.type === 'button') sync_pointer_boundary(state, event)
  const focus = event.type === 'key' ? focus_window(state) : pointer_window(state)
  const target = grab_target(state, event, focus) ?? focus
  dispatch_xi(state, target, kind.bit, kind.type, (window, mods) => device_event_body(state, event, window, mods))
  for (const client of state.clients) {
    if (client.closed) continue
    if (has_raw_selection(state, client, kind.raw)) {
      client.out.push(generic_event(client.sequence & 0xffff,
        { extension: entry.major, eventType: kind.rawType, body: raw_event_body(state, event) }, client.little))
    }
  }
}
const has_raw_selection = (state, client, bit) => {
  for (const [key, masks] of state.xiSelections ?? []) {
    if (!key.startsWith(`${client.id}:`)) continue
    if (has_event(masks, bit)) return true
  }
  return false
}

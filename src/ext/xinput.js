// XInputExtension 2.4 — XI1/XI2 devices, selections and the XI2 event path.

import { XINPUT, XINPUT_EVENT, XINPUT_CLASS, XINPUT_ERROR } from '../protocol/xinput.js'
import { generic_event } from '../protocol/events.js'
import { device_by_id, pointer_window, state_mask, set_focus, warp } from '../server/input.js'
import { TABLE, symbols_for } from '../server/keymap.js'

const BAD_DEVICE = XINPUT_ERROR.BadDevice
const SERVER_MAJOR = 2
const SERVER_MINOR = 4
const ALL_DEVICES = 0

export const extension = {
  name: 'XInputExtension',
  handle(ctx) {
    ctx.state.xiDeliver = (event) => deliver_xi2(ctx.state, event)
    const r = ctx.req.r
    switch (ctx.req.data) {
      case XINPUT.GetExtensionVersion: return version_reply(ctx, r, 1, true)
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
      case XINPUT.XIQueryVersion: return version_reply(ctx, r, SERVER_MAJOR, false)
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
      default: return ctx.bad()
    }
  },
}

const version_reply = (ctx, r, data, padded) => {
  r.u16()
  const client_minor = r.u16()
  return ctx.reply(data, (w) => {
    w.u16(SERVER_MAJOR).u16(Math.min(client_minor, SERVER_MINOR))
    if (padded) w.pad(20)
  })
}

const list_devices = (ctx) => {
  const devices = ctx.state.input.devices
  return ctx.reply(0, (w) => {
    w.u8(devices.length).pad(23)
    for (const device of devices) {
      const name = device.name ?? ''
      const type = device.type === 'keyboard' ? 'KEYBOARD' : device.type === 'tablet' ? 'TABLET' : 'MOUSE'
      w.u32(ctx.atom(type)).u8(device.id).u8(0).u16(name.length).pad(4)
      w.string8(name)
      w.align()
    }
  })
}

const device_request = (ctx, r, reply) => {
  const id = r.u8()
  r.pad(1)
  if (device_by_id(ctx.state, id) === null) return ctx.error(BAD_DEVICE, id)
  return reply ? ctx.reply(0, () => {}) : null
}

const use_of = (device) => (device.use === 'master' ? 0 : 1)
const f64 = (w, value) => {
  const bytes = new Uint8Array(8)
  new DataView(bytes.buffer).setFloat64(0, value, w.little)
  w.bytes(bytes)
}

const write_axis = (w, label, max, value) => {
  w.u32(label)
  f64(w, 0)
  f64(w, max)
  f64(w, value)
  w.u32(1).pad(4)
}

const write_key_class = (w) => {
  const codes = [...TABLE.keys()].sort((a, b) => a - b)
  w.u16(XINPUT_CLASS.Key).u16(0).u16(codes.length).pad(2)
  for (const code of codes) {
    const symbols = symbols_for(code)
    w.u16(code).u16(symbols.length)
    for (const symbol of symbols) w.u32(symbol)
  }
  w.align()
}

const write_button_class = (w) => {
  w.u16(XINPUT_CLASS.Button).u16(0).u16(5).pad(2)
  for (let i = 0; i < 5; i++) w.u32(0)
}

const write_valuator_class = (w, state, device) => {
  w.u16(XINPUT_CLASS.Valuator).u16(0).u16(2).u8(device.mode ?? 1).pad(1)
  write_axis(w, 0, state.screen.width, state.input.pointer.x)
  write_axis(w, 1, state.screen.height, state.input.pointer.y)
}

const write_device = (w, state, device) => {
  const name = device.name ?? ''
  w.u16(device.id).u8(use_of(device)).u8(device.attachment ?? 0).u8(device.enabled === false ? 0 : 1).pad(1)
  w.u16(name.length)
  w.string8(name)
  w.align()
  w.u16(device.type === 'keyboard' ? 1 : 2).pad(2)
  if (device.type === 'keyboard') write_key_class(w)
  else {
    write_button_class(w)
    write_valuator_class(w, state, device)
  }
}

const query_device = (ctx, r) => {
  const requested = r.u16()
  r.pad(2)
  const devices = requested === ALL_DEVICES ? ctx.state.input.devices : ctx.state.input.devices.filter((device) => device.id === requested)
  return ctx.reply(0, (w) => {
    w.u16(devices.length).pad(22)
    for (const device of devices) write_device(w, ctx.state, device)
  })
}

const select_events = (ctx, r) => {
  const window = r.u32()
  const count = r.u16()
  r.pad(2)
  const selections = ctx.state.xiSelections ?? (ctx.state.xiSelections = new Map())
  const key = `${ctx.client.id}:${window}`
  if (count === 0) {
    selections.delete(key)
    return null
  }
  const masks = new Map()
  for (let i = 0; i < count; i++) {
    const deviceid = r.u16()
    const length = r.u16()
    const words = new Uint32Array(length)
    for (let j = 0; j < length; j++) words[j] = r.u32()
    masks.set(deviceid, words)
  }
  selections.set(key, masks)
  return null
}

const query_pointer = (ctx, r) => {
  r.skip(4)
  const window = ctx.res(r.u32(), 'window')
  const state = ctx.state
  const pointer = state.input.pointer
  const winX = pointer.x - (window?.x ?? 0)
  const winY = pointer.y - (window?.y ?? 0)
  const mask = state_mask(state)
  return ctx.reply(0, (w) => {
    w.u32(state.screen.root).u32(0)
    w.i16(pointer.x).i16(pointer.y).i16(winX).i16(winY)
    w.u8(1).pad(1).u16(1).pad(2)
    w.u32(pointer.buttons)
    w.u32(mask).u32(0).u32(0).u32(mask)
  })
}

const warp_pointer = (ctx, r) => {
  r.skip(16)
  const dstX = r.i16()
  const dstY = r.i16()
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

const change_hierarchy = (ctx, r) => { r.skip(4); r.rest(); return null }

const set_client_pointer = (ctx, r) => {
  r.u32()
  const deviceid = r.u16()
  r.pad(2)
  const table = ctx.state.clientPointer ?? (ctx.state.clientPointer = new Map())
  table.set(ctx.client.id, deviceid)
  return null
}

const get_client_pointer = (ctx, r) => { r.u32(); const table = ctx.state.clientPointer ?? new Map(); return ctx.reply(0, (w) => w.u32(table.get(ctx.client.id) ?? 2)) }

const set_focus_device = (ctx, r) => { const focus = r.u32(); r.skip(8); set_focus(ctx.state, focus); return null }

const get_focus = (ctx, r) => { r.skip(4); return ctx.reply(0, (w) => w.u32(ctx.state.input.keyboard.focus)) }

const grab_device = (ctx, r) => {
  const deviceid = r.u16()
  r.pad(2)
  const time = r.u32()
  const cursor = r.u32()
  const window = r.u32()
  const grabMode = r.u8()
  const pairedMode = r.u8()
  const ownerEvents = r.u8()
  r.pad(1)
  const maskLen = r.u16()
  const mask = []
  for (let i = 0; i < maskLen; i++) mask.push(r.u32())
  if (device_by_id(ctx.state, deviceid) === null) return ctx.error(BAD_DEVICE, deviceid)
  ctx.state.xiGrab = { deviceid, time, cursor, window, grabMode, pairedMode, ownerEvents, mask }
  return ctx.reply(0, () => {})
}

const ungrab_device = (ctx, r) => { r.skip(4); r.u32(); ctx.state.xiGrab = null; return null }

const allow_events = (ctx, r) => { r.skip(12); return null }

const passive_grab = (ctx, r) => {
  const deviceid = r.u16()
  r.pad(2)
  r.skip(12)
  const detail = r.i32()
  const numModifiers = r.u16()
  const maskLen = r.u16()
  const grabMode = r.u8()
  const pairedMode = r.u8()
  const ownerEvents = r.u8()
  r.pad(1)
  for (let i = 0; i < maskLen; i++) r.u32()
  const modifiers = []
  for (let i = 0; i < numModifiers; i++) modifiers.push(r.u32())
  ctx.state.xiPassiveGrab = { deviceid, detail, modifiers, grabMode, pairedMode, ownerEvents }
  return ctx.reply(0, (w) => {
    w.u32(numModifiers)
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
  return ctx.reply(0, (w) => {
    w.u16(atoms.length).pad(22)
    for (const atom of atoms) w.u32(atom)
  })
}

const change_property = (ctx, r) => {
  const deviceid = r.u16()
  r.pad(2)
  const property = r.u32()
  const type = r.u32()
  const numItems = r.u32()
  const format = r.u8()
  const mode = r.u8()
  r.pad(2)
  const data = r.take(Math.ceil((numItems * format) / 8))
  r.align()
  const device = device_by_id(ctx.state, deviceid)
  if (device === null) return ctx.error(BAD_DEVICE, deviceid)
  const store = properties_of(device)
  if (type === 0) store.delete(property)
  else store.set(property, { type, format, mode, data: new Uint8Array(data) })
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

const write_property = (w, value, offset, length) => {
  const data = value?.data ?? new Uint8Array(0)
  const unit = Math.max(1, (value?.format ?? 8) / 8)
  const start = Math.min(data.length, offset * unit)
  const end = length === 0 ? data.length : Math.min(data.length, start + length * unit)
  const slice = data.subarray(start, end)
  w.u32(value?.type ?? 0).u32(Math.max(0, data.length - end)).u32(slice.length / unit)
  w.u8(value?.format ?? 0).pad(11)
  w.bytes(slice)
}

const get_property = (ctx, r) => {
  const deviceid = r.u16()
  r.pad(2)
  const property = r.u32()
  r.u32()
  const offset = r.u32()
  const length = r.u32()
  r.skip(4)
  const device = device_by_id(ctx.state, deviceid)
  if (device === null) return ctx.error(BAD_DEVICE, deviceid)
  const value = properties_of(device).get(property) ?? null
  return ctx.reply(0, (w) => write_property(w, value, offset, length))
}

const get_selected_events = (ctx, r) => {
  const window = r.u32()
  const masks = (ctx.state.xiSelections ?? new Map()).get(`${ctx.client.id}:${window}`) ?? new Map()
  return ctx.reply(0, (w) => {
    w.u16(masks.size).pad(22)
    for (const [deviceid, words] of masks) {
      w.u16(deviceid).u16(words.length)
      for (const word of words) w.u32(word)
    }
  })
}

const describe_event = (event) => {
  if (event.type === 'motion') return { bit: 1 << 0, type: XINPUT_EVENT.Motion }
  if (event.type === 'button') return event.pressed ? { bit: 1 << 2, type: XINPUT_EVENT.ButtonPress } : { bit: 1 << 3, type: XINPUT_EVENT.ButtonRelease }
  if (event.type === 'key') return event.pressed ? { bit: 1 << 4, type: XINPUT_EVENT.KeyPress } : { bit: 1 << 5, type: XINPUT_EVENT.KeyRelease }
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

const xi2_body = (state, event, window) => (w) => {
  const pointer = state.input.pointer
  const x = event.x ?? pointer.x
  const y = event.y ?? pointer.y
  w.u16(event.deviceid ?? (event.type === 'key' ? 3 : 2))
  w.u32(event.time ?? state.time)
  w.u32(event.type === 'key' ? event.keycode : event.button ?? 0)
  w.u32(state.screen.root).u32(window.id).u32(0)
  f64(w, event.rootX ?? x)
  f64(w, event.rootY ?? y)
  f64(w, x)
  f64(w, y)
  w.u16(1).pad(2)
  w.u32(pointer.buttons)
  w.u16(2).pad(2)
  f64(w, x)
  f64(w, y)
}

export const deliver_xi2 = (state, event) => {
  const entry = state.byName?.get('XInputExtension')
  const selections = state.xiSelections
  const kind = describe_event(event)
  if (entry === undefined || selections === undefined || kind === null) return
  const target = event.type === 'key' ? focus_window(state) : pointer_window(state)
  const chain = chain_of(state, target)
  for (const client of state.clients) {
    if (client.closed) continue
    for (const window of chain) {
      const masks = selections.get(`${client.id}:${window.id}`)
      if (masks === undefined || !has_event(masks, kind.bit)) continue
      client.out.push(generic_event(client.sequence & 0xffff, { extension: entry.major, eventType: kind.type, body: xi2_body(state, event, window) }))
      break
    }
  }
}

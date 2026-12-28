// devices — physical evdev nodes mapped onto XI2 slave devices with real
// capabilities, stable monotonic ids and hierarchy/device-change events.

import { HI_RES_PER_DETENT } from '../backend/evdev_events.js'
import { SCROLL_UNITS_PER_DETENT } from '../backend/touchpad.js'
import { allocate_device_id } from 'rt:x11/server/ext/xinput-device.js'
import { deliver_xi_device_changed, deliver_xi_hierarchy } from 'rt:x11/server/ext/xinput-events.js'
import { XINPUT_HIERARCHY_FLAG, XINPUT_SCROLL_FLAG, XINPUT_SCROLL_TYPE } from 'rt:x11/server/protocol/xinput.js'
import { core_master, master_of_device } from 'rt:x11/server/input/masters.js'

const XINPUT_DEVICE = Object.freeze({
  MasterPointer: 1, MasterKeyboard: 2, SlavePointer: 3, SlaveKeyboard: 4, FloatingSlave: 5,
})
const MAX_TOUCHES = 10

const encoder = new TextEncoder()

const type_of = (evdev) => {
  const pointer = evdev.caps.pointer || evdev.caps.relative || evdev.caps.touch || evdev.abs.x !== null
  return pointer ? 'pointer' : 'keyboard'
}

const scroll_capable = (evdev) =>
  evdev.caps.wheel === true || evdev.caps.hwheel === true || (evdev.caps.touch === true && evdev.direct !== true)

const touchpad_scroll = (evdev) => evdev.caps.touch === true && evdev.direct !== true && evdev.caps.wheel !== true

const scroll_increment = (evdev) =>
  touchpad_scroll(evdev) ? SCROLL_UNITS_PER_DETENT : HI_RES_PER_DETENT

const build_valuators = (evdev, type) => {
  if (type !== 'pointer') return []
  const list = []
  if (evdev.abs.x !== null) {
    list.push({
      number: 0, min: evdev.abs.x.minimum, max: evdev.abs.x.maximum, value: evdev.absX,
      mode: 1, resolution: evdev.abs.x.resolution ?? 0,
    })
  } else if (evdev.caps.relative === true) {
    list.push({ number: 0, min: -1, max: 1, value: 0, mode: 0, resolution: 0 })
  }
  if (evdev.abs.y !== null) {
    list.push({
      number: 1, min: evdev.abs.y.minimum, max: evdev.abs.y.maximum, value: evdev.absY,
      mode: 1, resolution: evdev.abs.y.resolution ?? 0,
    })
  } else if (evdev.caps.relative === true) {
    list.push({ number: 1, min: -1, max: 1, value: 0, mode: 0, resolution: 0 })
  }
  if (!scroll_capable(evdev)) return list
  list.push({ number: 2, min: -10000, max: 10000, value: 0, mode: 0, resolution: 0 })
  list.push({ number: 3, min: -10000, max: 10000, value: 0, mode: 0, resolution: 0 })
  return list
}

const build_scrolls = (evdev, type) => {
  if (type !== 'pointer' || !scroll_capable(evdev)) return []
  const vertical = evdev.caps.wheel === true || touchpad_scroll(evdev)
  const horizontal = evdev.caps.hwheel === true || touchpad_scroll(evdev)
  const increment = scroll_increment(evdev)
  const list = []
  if (vertical) {
    list.push({
      number: 2, type: XINPUT_SCROLL_TYPE.Vertical, flags: XINPUT_SCROLL_FLAG.Preferred, increment,
    })
  }
  if (horizontal) {
    list.push({
      number: 3, type: XINPUT_SCROLL_TYPE.Horizontal, flags: XINPUT_SCROLL_FLAG.Preferred, increment,
    })
  }
  return list
}

const build_touch = (evdev) => {
  if (evdev.caps.touch !== true) return null
  return { mode: evdev.direct === true ? 1 : 2, numTouches: MAX_TOUCHES }
}

const build_gesture = (evdev) => touchpad_scroll(evdev) ? { numTouches: 4 } : null

const seed_properties = (state, device, evdev) => {
  const properties = new Map()
  const string_type = state.atoms.intern('STRING')
  const integer_type = state.atoms.intern('INTEGER')
  if (evdev.name) {
    properties.set(state.atoms.intern('Device Name'), {
      type: string_type, format: 8, mode: 0, data: encoder.encode(evdev.name),
    })
  }
  if (evdev.path) {
    properties.set(state.atoms.intern('Device Node'), {
      type: string_type, format: 8, mode: 0, data: encoder.encode(evdev.path),
    })
  }
  properties.set(state.atoms.intern('Device Enabled'), {
    type: integer_type, format: 8, mode: 0, data: Uint8Array.of(device.enabled ? 1 : 0),
  })
  return properties
}

const info_of = (device, flags) => ({
  deviceid: device.id,
  attachment: device.attachment ?? 0,
  use: use_code(device),
  enabled: device.enabled !== false,
  flags,
})

const use_code = (device) => {
  if (device.use === 'master') return device.type === 'keyboard' ? XINPUT_DEVICE.MasterKeyboard : XINPUT_DEVICE.MasterPointer
  if ((device.attachment ?? 0) === 0) return XINPUT_DEVICE.FloatingSlave
  return device.type === 'keyboard' ? XINPUT_DEVICE.SlaveKeyboard : XINPUT_DEVICE.SlavePointer
}

const core_device_id = (state, type) => {
  const core = core_master(state)
  if (core !== null && core !== undefined) return type === 'keyboard' ? core.keyboardId : core.pointerId
  return type === 'keyboard' ? state.input?.core?.keyboard ?? 3 : state.input?.core?.pointer ?? 2
}

const attach_master_id = (state, evdev, type) => {
  if (Number.isInteger(evdev.masterId)) {
    const found = state.input.devices.find((device) =>
      device.id === evdev.masterId && device.use === 'master' && device.type === type)
    if (found !== undefined) return found.id
    for (const pair of state.input?.masters?.values?.() ?? []) {
      const id = type === 'keyboard' ? pair.keyboardId : pair.pointerId
      if (id === evdev.masterId) return id
    }
  }
  return core_device_id(state, type)
}

export const attach_evdev = (state, evdev) => {
  if (evdev.xiDevice !== undefined && evdev.xiDevice !== null) return evdev.xiDevice
  const type = type_of(evdev)
  const masterId = attach_master_id(state, evdev, type)
  const id = allocate_device_id(state)
  const valuators = build_valuators(evdev, type)
  const scrolls = build_scrolls(evdev, type)
  const device = {
    id,
    name: evdev.name || (type === 'keyboard' ? 'dominux evdev keyboard' : 'dominux evdev pointer'),
    phys: evdev.phys ?? '',
    node: evdev.path ?? '',
    use: 'slave',
    type,
    attachment: masterId,
    enabled: true,
    buttons: type === 'keyboard' ? 0 : Math.max(evdev.caps.buttonCount ?? 1, 1),
    axes: valuators.length,
    scroll: scrolls.length > 0,
    keyCodes: type === 'keyboard' ? (evdev.keyCodes ?? []) : [],
    valuators,
    scrolls,
    touch: build_touch(evdev),
    gesture: build_gesture(evdev),
    properties: new Map(),
    evdev,
  }
  device.properties = seed_properties(state, device, evdev)
  evdev.xiId = id
  evdev.xiType = type
  evdev.xiDevice = device
  state.input.devices.push(device)
  const flags = XINPUT_HIERARCHY_FLAG.SlaveAdded | XINPUT_HIERARCHY_FLAG.SlaveAttached |
    XINPUT_HIERARCHY_FLAG.DeviceEnabled
  deliver_xi_hierarchy(state, flags, [info_of(device, flags)])
  deliver_xi_device_changed(state, device, masterId)
  return device
}

export const detach_evdev = (state, evdev) => {
  const device = evdev.xiDevice ?? state.input.devices.find((entry) => entry.id === evdev.xiId) ?? null
  if (device === null) return null
  state.input.devices = state.input.devices.filter((entry) => entry !== device)
  state.input.scrollValues?.delete(device.id)
  const flags = XINPUT_HIERARCHY_FLAG.SlaveRemoved | XINPUT_HIERARCHY_FLAG.SlaveDetached |
    XINPUT_HIERARCHY_FLAG.DeviceDisabled
  deliver_xi_hierarchy(state, flags, [info_of(device, flags)])
  deliver_xi_device_changed(state, device, device.attachment ?? core_device_id(state, device.type))
  delete evdev.xiDevice
  delete evdev.xiId
  delete evdev.xiType
  return device
}

const live_record = (state, device) => {
  if (device?.xiDevice !== undefined && device?.xiDevice !== null) return device.xiDevice
  if (state !== null && state !== undefined && device?.xiId !== undefined) {
    return state.input.devices.find((entry) => entry.id === device.xiId) ?? null
  }
  return null
}

export const device_source = (device, state = null) => {
  const record = live_record(state, device)
  if (record !== null) {
    const attachment = record.attachment ?? 0
    if (attachment === 0) return { deviceid: 0, sourceid: record.id, master: false, floating: true }
    return { deviceid: attachment, sourceid: record.id, master: true }
  }
  if (state !== null && state !== undefined) {
    const keyboard = device.caps?.keyboard === true && device.caps?.pointer !== true
    const masterId = core_device_id(state, keyboard ? 'keyboard' : 'pointer')
    const sourceId = state.input.devices.find((entry) =>
      entry.use === 'slave' && entry.type === (keyboard ? 'keyboard' : 'pointer'))?.id ?? (keyboard ? 5 : 4)
    return { deviceid: masterId, sourceid: sourceId, master: true }
  }
  const keyboard = device.caps?.keyboard === true && device.caps?.pointer !== true
  return keyboard
    ? { deviceid: 3, sourceid: 5, master: true }
    : { deviceid: 2, sourceid: 4, master: true }
}

export const device_master = (state, device) => {
  const record = live_record(state, device)
  if (record === null) return null
  return master_of_device(state, record.id)
}

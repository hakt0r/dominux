import { GATT_CHARACTERISTIC as CHAR, GATT_DESCRIPTOR, GATT_PROPERTIES as PROP, GATT_SERVICE as SERVICE } from '../gatt/constants.js'
import { same_uuid } from '../gatt/uuid.js'
import { parse_report_map } from './report_map.js'
import {
  HID_PROTOCOL, HID_REPORT_TYPE, parse_battery_level, parse_hid_information, parse_pnp_id,
  parse_report_reference, valid_battery_level,
} from './values.js'

const noop = () => {}
const the_error = (error) => error
const has_property = (characteristic, mask) => ((characteristic?.properties ?? 0) & mask) !== 0
const supports_notify = (characteristic) =>
  has_property(characteristic, PROP.NOTIFY) || has_property(characteristic, PROP.INDICATE)
const is_indicate = (characteristic) =>
  has_property(characteristic, PROP.INDICATE) && !has_property(characteristic, PROP.NOTIFY)

const infer_reference = (characteristic) => {
  if (supports_notify(characteristic)) return { report_id: 0, report_type: HID_REPORT_TYPE.INPUT }
  if (has_property(characteristic, PROP.WRITE) || has_property(characteristic, PROP.WRITE_WITHOUT_RESPONSE)) {
    return { report_id: 0, report_type: HID_REPORT_TYPE.OUTPUT }
  }
  return { report_id: 0, report_type: HID_REPORT_TYPE.FEATURE }
}

const read_report_reference = async (gatt, characteristic) => {
  const descriptor = gatt.find_descriptor(characteristic, GATT_DESCRIPTOR.REPORT_REFERENCE)
  if (descriptor === null) return infer_reference(characteristic)
  const value = await gatt.read(descriptor.handle)
  if (value instanceof Error) return value
  const parsed = parse_report_reference(value)
  if (parsed instanceof Error) return parsed
  descriptor.value = value.slice()
  return parsed
}

const first_text = (...values) => values.find((value) => typeof value === 'string' && value.trim() !== '') ?? null

const first_number = (...values) => values.find((value) => Number.isInteger(value)) ?? 0

const read_optional = async (gatt, characteristic) => {
  if (characteristic === null) return null
  const value = await gatt.read(characteristic.value_handle)
  return value instanceof Error ? null : value
}

const matching_characteristic = (service, uuid) =>
  (service.characteristics ?? []).find((characteristic) => same_uuid(characteristic.uuid, uuid)) ?? null

const read_device_info = async (gatt) => {
  const service = gatt.find_service(SERVICE.DEVICE_INFORMATION)
  if (service === null) return { manufacturer: null, model: null, firmware: null, software: null, pnp: null }
  const read_string = async (uuid) => {
    const value = await read_optional(gatt, matching_characteristic(service, uuid))
    return value === null ? null : new TextDecoder().decode(value).replace(/\0+$/, '')
  }
  const pnp_value = await read_optional(gatt, matching_characteristic(service, CHAR.PNP_ID))
  const pnp = pnp_value === null ? null : parse_pnp_id(pnp_value)
  return {
    manufacturer: await read_string(CHAR.MANUFACTURER_NAME),
    model: await read_string(CHAR.MODEL_NUMBER),
    firmware: await read_string(CHAR.FIRMWARE_REVISION),
    software: await read_string(CHAR.SOFTWARE_REVISION),
    pnp: pnp instanceof Error ? null : pnp,
  }
}

const ensure_database = async (gatt) => {
  if (gatt.services().length > 0) return null
  const discovered = await gatt.discover_all()
  return discovered instanceof Error ? discovered : null
}

const read_protocol_mode = async (gatt, service) => {
  const characteristic = matching_characteristic(service, CHAR.PROTOCOL_MODE)
  if (characteristic === null) return { value: null, error: null }
  const bytes = await gatt.read(characteristic.value_handle)
  if (bytes instanceof Error) return { value: null, error: bytes }
  let mode = bytes[0] ?? HID_PROTOCOL.REPORT
  if (mode !== HID_PROTOCOL.REPORT) {
    const write_mode = has_property(characteristic, PROP.WRITE)
      ? 'request'
      : (has_property(characteristic, PROP.WRITE_WITHOUT_RESPONSE) ? 'command' : null)
    if (write_mode !== null) {
      const written = await gatt.write(characteristic.value_handle, Uint8Array.of(HID_PROTOCOL.REPORT), { mode: write_mode })
      if (!(written instanceof Error)) mode = HID_PROTOCOL.REPORT
    }
  }
  return { value: mode, error: null }
}

const collect_reports = async (gatt, service) => {
  const reports = []
  for (const characteristic of service.characteristics ?? []) {
    if (!same_uuid(characteristic.uuid, CHAR.REPORT)) continue
    const reference = await read_report_reference(gatt, characteristic)
    if (reference instanceof Error) return reference
    reports.push({ ...reference, characteristic })
  }
  return reports
}

const subscribe_characteristic = async (gatt, characteristic, callback, options = {}) => {
  if (!supports_notify(characteristic)) return { error: null, subscribed: false }
  if (gatt.find_descriptor(characteristic, GATT_DESCRIPTOR.CCCD) === null) return { error: null, subscribed: false }
  const result = await gatt.subscribe(characteristic, callback, { indicate: is_indicate(characteristic) })
  if (result instanceof Error) return { error: result, subscribed: false }
  return { error: null, subscribed: true }
}

const read_battery = async (gatt, on_battery) => {
  const characteristic = gatt.find_service_characteristic(SERVICE.BATTERY, CHAR.BATTERY_LEVEL)
  if (characteristic === null) return { requirement: null, subscribe: null }
  let battery = null
  const bytes = await gatt.read(characteristic.value_handle)
  if (!(bytes instanceof Error)) {
    const parsed = parse_battery_level(bytes)
    const valid = parsed instanceof Error ? null : valid_battery_level(parsed)
    if (valid !== null) {
      battery = valid
      await Promise.resolve().then(() => on_battery(valid)).catch(the_error)
    }
  }
  const deliver = async (value) => {
    const parsed = parse_battery_level(value)
    if (parsed instanceof Error) return null
    const valid = valid_battery_level(parsed)
    if (valid === null) return null
    await Promise.resolve().then(() => on_battery(valid)).catch(the_error)
    return null
  }
  return { requirement: battery, subscribe: { characteristic, deliver } }
}

export const setup_hogp = async ({
  gatt,
  uhid,
  record = {},
  options = {},
  on_battery = noop,
  on_error = noop,
} = {}) => {
  if (gatt === null || gatt === undefined) return new Error('hogp: GATT client is required')
  if (uhid === null || uhid === undefined) return new Error('hogp: uhid bridge is required')
  const ready = await ensure_database(gatt)
  if (ready instanceof Error) return ready
  const service = gatt.find_service(SERVICE.HID)
  if (service === null) return new Error('hogp: HID service not found')
  const report_map_characteristic = matching_characteristic(service, CHAR.REPORT_MAP)
  if (report_map_characteristic === null) return new Error('hogp: report map characteristic not found')
  const report_map = await gatt.read(report_map_characteristic.value_handle)
  if (report_map instanceof Error) return report_map
  const report_map_info = parse_report_map(report_map)
  if (report_map_info instanceof Error) return report_map_info
  const hid_information_characteristic = matching_characteristic(service, CHAR.HID_INFORMATION)
  let hid_information = null
  if (hid_information_characteristic !== null) {
    const bytes = await gatt.read(hid_information_characteristic.value_handle)
    if (bytes instanceof Error) return bytes
    hid_information = parse_hid_information(bytes)
    if (hid_information instanceof Error) return hid_information
  }
  const protocol = await read_protocol_mode(gatt, service)
  if (protocol.error instanceof Error) return protocol.error
  const reports = await collect_reports(gatt, service)
  if (reports instanceof Error) return reports
  const device_info = await read_device_info(gatt)
  const name = first_text(options.name, record.name, record.alias, device_info.model,
    device_info.manufacturer) ?? 'Bluetooth HID'
  const vendor = first_number(options.vendor, record.vendor_id, device_info.pnp?.vendor_id, 0)
  const product = first_number(options.product, record.product_id, device_info.pnp?.product_id, 0)
  const created = await uhid.create(report_map, {
    name,
    vendor,
    product,
    bus: options.bus,
  })
  if (created instanceof Error) return created
  const input_reports = reports.filter((entry) => entry.report_type === HID_REPORT_TYPE.INPUT)
  const output_reports = reports.filter((entry) => entry.report_type === HID_REPORT_TYPE.OUTPUT)
  const feature_reports = reports.filter((entry) => entry.report_type === HID_REPORT_TYPE.FEATURE)
  const deliver_input = (report_id) => async (value) => {
    const sent = await uhid.send_input(report_id, value)
    if (sent instanceof Error && typeof on_error === 'function') on_error(sent)
    return sent
  }
  for (const entry of input_reports) {
    const subscribed = await subscribe_characteristic(gatt, entry.characteristic, deliver_input(entry.report_id))
    if (subscribed.error instanceof Error) return subscribed.error
  }
  for (const uuid of [CHAR.BOOT_KEYBOARD_INPUT_REPORT, CHAR.BOOT_MOUSE_INPUT_REPORT]) {
    const boot = matching_characteristic(service, uuid)
    if (boot === null) continue
    const subscribed = await subscribe_characteristic(gatt, boot, deliver_input(0))
    if (subscribed.error instanceof Error) return subscribed.error
  }
  const battery_state = { value: null }
  const battery = await read_battery(gatt, (level) => {
    battery_state.value = level
    return on_battery(level)
  })
  if (battery.requirement !== null) battery_state.value = battery.requirement
  if (battery.subscribe !== null) {
    await subscribe_characteristic(gatt, battery.subscribe.characteristic, battery.subscribe.deliver)
  }
  const find_report = (report_id, report_type) =>
    reports.find((entry) => entry.report_id === report_id && entry.report_type === report_type) ?? null
  const pick_output = (report_id) => {
    if (report_id === undefined || report_id === null) return output_reports[0] ?? null
    const exact = output_reports.find((entry) => entry.report_id === report_id)
    return exact ?? (output_reports.length === 1 ? output_reports[0] : null)
  }
  const write_output = async (report_id, data) => {
    const target = pick_output(report_id)
    if (target === null) return new Error('hogp: output report not found')
    return gatt.write_characteristic(target.characteristic, data)
  }
  const read_feature = async (report_id) => {
    const target = feature_reports.find((entry) => entry.report_id === report_id) ?? null
    if (target === null) return new Error('hogp: feature report not found')
    return gatt.read(target.characteristic.value_handle)
  }
  const write_feature = async (report_id, data) => {
    const target = feature_reports.find((entry) => entry.report_id === report_id) ?? null
    if (target === null) return new Error('hogp: feature report not found')
    return gatt.write_characteristic(target.characteristic, data)
  }
  return {
    name,
    vendor,
    product,
    report_map,
    report_map_info,
    hid_information,
    protocol_mode: protocol.value,
    device_info,
    reports,
    input_reports,
    output_reports,
    feature_reports,
    find_report,
    write_output,
    read_feature,
    write_feature,
    get battery() {
      return battery_state.value
    },
  }
}

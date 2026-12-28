import {
  AVCTP_BROWSING_PSM, AVCTP_PSM, AVDTP_PSM, HID_PSM_CONTROL, HID_PSM_INTERRUPT,
  RFCOMM_PSM, SDP_ATTR, SDP_UUID,
} from './constants.js'
import { decode_attribute_list, decode_text, normalize_uuid, uuid_number } from './codec.js'

const PROTOCOL = Object.freeze({
  RFCOMM: 0x0003,
  HIDP: 0x0011,
  AVCTP: 0x0017,
  AVDTP: 0x0019,
  L2CAP: 0x0100,
})

const as_attributes = (input) => {
  if (input instanceof Map) return input
  if (input instanceof Uint8Array) return decode_attribute_list(input)
  if (Array.isArray(input)) return new Map(input)
  return new Error('sdp: expected attributes')
}

const uuid_list = (value) => {
  if (!Array.isArray(value)) return []
  return value.map((entry) => normalize_uuid(entry)).filter((entry) => entry !== null)
}

export const service_classes = (attributes) => {
  const attrs = as_attributes(attributes)
  return attrs instanceof Error ? attrs : uuid_list(attrs.get(SDP_ATTR.SERVICE_CLASS_ID_LIST))
}

const has_class = (classes, uuid) => {
  const wanted = normalize_uuid(uuid)
  return classes.some((entry) => entry === wanted)
}

const parse_descriptor_list = (value) => {
  if (!Array.isArray(value)) return []
  const descriptors = []
  for (const entry of value) {
    if (!Array.isArray(entry) || entry.length === 0) continue
    const uuid = normalize_uuid(entry[0])
    if (uuid === null) continue
    const params = entry.slice(1)
    const protocol = uuid_number(uuid)
    const descriptor = { uuid, protocol, params, psm: null, channel: null, version: null }
    if (protocol === PROTOCOL.L2CAP) descriptor.psm = typeof params[0] === 'number' ? params[0] : null
    else if (protocol === PROTOCOL.RFCOMM) descriptor.channel = typeof params[0] === 'number' ? params[0] : null
    else if (protocol === PROTOCOL.AVDTP || protocol === PROTOCOL.AVCTP) {
      descriptor.version = typeof params[0] === 'number' ? params[0] : null
    }
    descriptors.push(descriptor)
  }
  return descriptors
}

export const protocol_descriptor_lists = (attributes) => {
  const attrs = as_attributes(attributes)
  if (attrs instanceof Error) return attrs
  const primary = parse_descriptor_list(attrs.get(SDP_ATTR.PROTOCOL_DESCRIPTOR_LIST))
  const additional_raw = attrs.get(SDP_ATTR.ADDITIONAL_PROTOCOL_DESCRIPTOR_LISTS)
  const additional = Array.isArray(additional_raw)
    ? additional_raw.map((entry) => parse_descriptor_list(entry)).filter((entry) => entry.length > 0)
    : []
  return { primary, additional }
}

const l2cap_psms = (lists) => {
  const psms = []
  for (const list of [lists.primary, ...lists.additional]) {
    for (const descriptor of list) {
      if (descriptor.protocol === PROTOCOL.L2CAP && Number.isInteger(descriptor.psm)) psms.push(descriptor.psm)
    }
  }
  return psms
}

const find_protocol = (lists, protocol) => {
  for (const list of [lists.primary, ...lists.additional]) {
    const found = list.find((descriptor) => descriptor.protocol === protocol)
    if (found !== undefined) return found
  }
  return null
}

const profile_entries = (attrs) => {
  const value = attrs.get(SDP_ATTR.BLUETOOTH_PROFILE_DESCRIPTOR_LIST)
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    if (!Array.isArray(entry) || entry.length === 0) return []
    const uuid = normalize_uuid(entry[0])
    if (uuid === null) return []
    return [{ uuid, protocol: uuid_number(uuid), version: typeof entry[1] === 'number' ? entry[1] : null }]
  })
}

const profile_version = (attrs, preferred) => {
  const entries = profile_entries(attrs)
  const wanted = normalize_uuid(preferred)
  const match = entries.find((entry) => entry.uuid === wanted)
  if (match !== undefined) return match.version
  return entries.length > 0 ? entries[0].version : null
}

const text_attribute = (attrs, id) => {
  const value = attrs.get(id)
  return value instanceof Uint8Array ? decode_text(value) : (typeof value === 'string' ? value : '')
}

const number_attribute = (attrs, id, fallback = null) => {
  const value = attrs.get(id)
  return typeof value === 'number' ? value : fallback
}

const boolean_attribute = (attrs, id) => attrs.get(id) === true

const truthy_attribute = (attrs, id) => {
  const value = attrs.get(id)
  return value === true || (typeof value === 'number' && value !== 0)
}

const descriptor_bytes = (item) => {
  if (item instanceof Uint8Array) return item
  if (Array.isArray(item)) {
    const found = item.find((entry) => entry instanceof Uint8Array || typeof entry === 'string')
    if (found instanceof Uint8Array) return found
    if (typeof found === 'string') return new TextEncoder().encode(found)
  }
  if (typeof item === 'string') return new TextEncoder().encode(item)
  return null
}

const report_descriptor_of = (attr) => {
  if (!Array.isArray(attr)) return null
  if (attr.length === 0) return null
  if (attr.every((entry) => Array.isArray(entry))) {
    for (const entry of attr) {
      if (entry.length < 2) continue
      if (Number(entry[0]) === 0x22) {
        const bytes = descriptor_bytes(entry[1])
        if (bytes !== null) return bytes
      }
    }
    return null
  }
  for (let index = 0; index + 1 < attr.length; index += 2) {
    if (Number(attr[index]) !== 0x22) continue
    const bytes = descriptor_bytes(attr[index + 1])
    if (bytes !== null) return bytes
  }
  return null
}

export const is_hid_record = (attributes) => {
  const attrs = as_attributes(attributes)
  if (attrs instanceof Error) return false
  return has_class(uuid_list(attrs.get(SDP_ATTR.SERVICE_CLASS_ID_LIST)), SDP_UUID.HID)
}

export const parse_hid_record = (attributes) => {
  const attrs = as_attributes(attributes)
  if (attrs instanceof Error) return attrs
  const classes = uuid_list(attrs.get(SDP_ATTR.SERVICE_CLASS_ID_LIST))
  if (!has_class(classes, SDP_UUID.HID)) return new Error('sdp: not a HID service record')
  const lists = protocol_descriptor_lists(attrs)
  if (lists instanceof Error) return lists
  const psms = l2cap_psms(lists)
  const control_psm = psms.includes(HID_PSM_CONTROL) ? HID_PSM_CONTROL : (psms[0] ?? HID_PSM_CONTROL)
  const interrupt_psm = psms.find((psm) => psm !== control_psm) ??
    (control_psm === HID_PSM_CONTROL ? HID_PSM_INTERRUPT : HID_PSM_CONTROL)
  const report_descriptor = report_descriptor_of(attrs.get(SDP_ATTR.HID_DESCRIPTOR_LIST))
  if (report_descriptor === null || report_descriptor.length === 0) {
    return new Error('sdp: HID report descriptor missing')
  }
  return {
    kind: 'hid',
    service_classes: classes,
    service_name: text_attribute(attrs, SDP_ATTR.SERVICE_NAME),
    control_psm,
    interrupt_psm,
    report_descriptor,
    release_number: number_attribute(attrs, SDP_ATTR.HID_DEVICE_RELEASE_NUMBER),
    parser_version: number_attribute(attrs, SDP_ATTR.HID_PARSER_VERSION),
    subclass: number_attribute(attrs, SDP_ATTR.HID_DEVICE_SUBCLASS, 0),
    country_code: number_attribute(attrs, SDP_ATTR.HID_COUNTRY_CODE, 0),
    virtual_cable: boolean_attribute(attrs, SDP_ATTR.HID_VIRTUAL_CABLE),
    reconnect_initiate: boolean_attribute(attrs, SDP_ATTR.HID_RECONNECT_INITIATE),
    battery_power: boolean_attribute(attrs, SDP_ATTR.HID_BATTERY_POWER),
    remote_wake: boolean_attribute(attrs, SDP_ATTR.HID_REMOTE_WAKE),
    profile_version: number_attribute(attrs, SDP_ATTR.HID_PROFILE_VERSION) ??
      profile_version(attrs, SDP_UUID.HID),
    supervision_timeout: number_attribute(attrs, SDP_ATTR.HID_SUPERVISION_TIMEOUT),
    normally_connectable: boolean_attribute(attrs, SDP_ATTR.HID_NORMALLY_CONNECTABLE),
    boot_device: boolean_attribute(attrs, SDP_ATTR.HID_BOOT_DEVICE),
    protocol_descriptors: lists.primary,
    additional_protocol_descriptors: lists.additional,
  }
}

export const is_a2dp_record = (attributes) => {
  const attrs = as_attributes(attributes)
  if (attrs instanceof Error) return false
  const classes = uuid_list(attrs.get(SDP_ATTR.SERVICE_CLASS_ID_LIST))
  return has_class(classes, SDP_UUID.AUDIO_SOURCE) || has_class(classes, SDP_UUID.AUDIO_SINK) ||
    has_class(classes, SDP_UUID.A2DP)
}

export const parse_a2dp_record = (attributes) => {
  const attrs = as_attributes(attributes)
  if (attrs instanceof Error) return attrs
  const classes = uuid_list(attrs.get(SDP_ATTR.SERVICE_CLASS_ID_LIST))
  if (!has_class(classes, SDP_UUID.AUDIO_SOURCE) && !has_class(classes, SDP_UUID.AUDIO_SINK) &&
      !has_class(classes, SDP_UUID.A2DP)) {
    return new Error('sdp: not an A2DP service record')
  }
  const lists = protocol_descriptor_lists(attrs)
  if (lists instanceof Error) return lists
  const psms = l2cap_psms(lists)
  const avdtp = find_protocol(lists, PROTOCOL.AVDTP)
  const source = has_class(classes, SDP_UUID.AUDIO_SOURCE)
  const sink = has_class(classes, SDP_UUID.AUDIO_SINK)
  const role = source && sink ? 'both' : (source ? 'source' : (sink ? 'sink' : 'unknown'))
  return {
    kind: 'a2dp',
    service_classes: classes,
    role,
    psm: psms.includes(AVDTP_PSM) ? AVDTP_PSM : (psms[0] ?? AVDTP_PSM),
    avdtp_version: avdtp?.version ?? null,
    profile_version: profile_version(attrs, SDP_UUID.A2DP),
    supported_features: number_attribute(attrs, SDP_ATTR.SUPPORTED_FEATURES, 0),
    service_name: text_attribute(attrs, SDP_ATTR.SERVICE_NAME),
    provider_name: text_attribute(attrs, SDP_ATTR.SERVICE_PROVIDER_NAME),
    protocol_descriptors: lists.primary,
    additional_protocol_descriptors: lists.additional,
  }
}

export const is_avrcp_record = (attributes) => {
  const attrs = as_attributes(attributes)
  if (attrs instanceof Error) return false
  const classes = uuid_list(attrs.get(SDP_ATTR.SERVICE_CLASS_ID_LIST))
  return has_class(classes, SDP_UUID.AVRCP_TARGET) || has_class(classes, SDP_UUID.AVRCP_CONTROLLER) ||
    has_class(classes, SDP_UUID.AVRCP)
}

export const parse_avrcp_record = (attributes) => {
  const attrs = as_attributes(attributes)
  if (attrs instanceof Error) return attrs
  const classes = uuid_list(attrs.get(SDP_ATTR.SERVICE_CLASS_ID_LIST))
  if (!has_class(classes, SDP_UUID.AVRCP_TARGET) && !has_class(classes, SDP_UUID.AVRCP_CONTROLLER) &&
      !has_class(classes, SDP_UUID.AVRCP)) {
    return new Error('sdp: not an AVRCP service record')
  }
  const lists = protocol_descriptor_lists(attrs)
  if (lists instanceof Error) return lists
  const psms = l2cap_psms(lists)
  const avctp = find_protocol(lists, PROTOCOL.AVCTP)
  const target = has_class(classes, SDP_UUID.AVRCP_TARGET)
  const controller = has_class(classes, SDP_UUID.AVRCP_CONTROLLER)
  const role = target && controller ? 'both' : (target ? 'target' : (controller ? 'controller' : 'unknown'))
  return {
    kind: 'avrcp',
    service_classes: classes,
    role,
    psm: psms.includes(AVCTP_PSM) ? AVCTP_PSM : (psms[0] ?? AVCTP_PSM),
    browsing_psm: psms.includes(AVCTP_BROWSING_PSM) ? AVCTP_BROWSING_PSM : null,
    avctp_version: avctp?.version ?? null,
    profile_version: profile_version(attrs, SDP_UUID.AVRCP),
    supported_features: number_attribute(attrs, SDP_ATTR.SUPPORTED_FEATURES, 0),
    service_name: text_attribute(attrs, SDP_ATTR.SERVICE_NAME),
    protocol_descriptors: lists.primary,
    additional_protocol_descriptors: lists.additional,
  }
}

export const is_hfp_record = (attributes) => {
  const attrs = as_attributes(attributes)
  if (attrs instanceof Error) return false
  const classes = uuid_list(attrs.get(SDP_ATTR.SERVICE_CLASS_ID_LIST))
  return has_class(classes, SDP_UUID.HFP) || has_class(classes, SDP_UUID.HFP_AG) ||
    has_class(classes, SDP_UUID.HEADSET) || has_class(classes, SDP_UUID.HEADSET_AG) ||
    has_class(classes, SDP_UUID.HEADSET_HS)
}

export const parse_hfp_record = (attributes) => {
  const attrs = as_attributes(attributes)
  if (attrs instanceof Error) return attrs
  const classes = uuid_list(attrs.get(SDP_ATTR.SERVICE_CLASS_ID_LIST))
  if (!has_class(classes, SDP_UUID.HFP) && !has_class(classes, SDP_UUID.HFP_AG) &&
      !has_class(classes, SDP_UUID.HEADSET) && !has_class(classes, SDP_UUID.HEADSET_AG) &&
      !has_class(classes, SDP_UUID.HEADSET_HS)) {
    return new Error('sdp: not an HFP/HSP service record')
  }
  const lists = protocol_descriptor_lists(attrs)
  if (lists instanceof Error) return lists
  const psms = l2cap_psms(lists)
  const rfcomm = find_protocol(lists, PROTOCOL.RFCOMM)
  const role = has_class(classes, SDP_UUID.HFP) ? 'handsfree'
    : (has_class(classes, SDP_UUID.HFP_AG) ? 'audio_gateway'
      : (has_class(classes, SDP_UUID.HEADSET_AG) ? 'headset_ag' : 'headset'))
  return {
    kind: 'hfp',
    service_classes: classes,
    role,
    psm: psms.includes(RFCOMM_PSM) ? RFCOMM_PSM : (psms[0] ?? RFCOMM_PSM),
    rfcomm_channel: rfcomm?.channel ?? null,
    profile_version: profile_version(attrs, role === 'audio_gateway' ? SDP_UUID.HFP_AG : SDP_UUID.HFP),
    supported_features: number_attribute(attrs, SDP_ATTR.SUPPORTED_FEATURES, 0),
    network: truthy_attribute(attrs, SDP_ATTR.NETWORK),
    service_name: text_attribute(attrs, SDP_ATTR.SERVICE_NAME),
    protocol_descriptors: lists.primary,
    additional_protocol_descriptors: lists.additional,
  }
}

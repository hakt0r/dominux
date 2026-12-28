import { GATT_PROPERTIES } from './constants.js'

const BASE_FLAGS = Object.freeze([
  [GATT_PROPERTIES.BROADCAST, 'broadcast'],
  [GATT_PROPERTIES.READ, 'read'],
  [GATT_PROPERTIES.WRITE_WITHOUT_RESPONSE, 'write-without-response'],
  [GATT_PROPERTIES.WRITE, 'write'],
  [GATT_PROPERTIES.NOTIFY, 'notify'],
  [GATT_PROPERTIES.INDICATE, 'indicate'],
  [GATT_PROPERTIES.AUTHENTICATED_SIGNED_WRITES, 'authenticated-signed-writes'],
  [GATT_PROPERTIES.EXTENDED_PROPERTIES, 'extended-properties'],
])

const EXTRA_FLAGS = Object.freeze({
  'reliable-write': GATT_PROPERTIES.WRITE,
  'writable-auxiliaries': GATT_PROPERTIES.WRITE,
  'encrypt-read': GATT_PROPERTIES.READ,
  'encrypt-write': GATT_PROPERTIES.WRITE,
  'encrypt-authenticated-read': GATT_PROPERTIES.READ,
  'encrypt-authenticated-write': GATT_PROPERTIES.WRITE,
  'secure-read': GATT_PROPERTIES.READ,
  'secure-write': GATT_PROPERTIES.WRITE,
})

export const flags_from_properties = (bits) =>
  BASE_FLAGS.filter(([mask]) => (Number(bits) & mask) !== 0).map(([, name]) => name)

export const properties_from_flags = (flags) => {
  let bits = 0
  for (const flag of Array.isArray(flags) ? flags : []) {
    const base = BASE_FLAGS.find(([, name]) => name === flag)
    if (base !== undefined) bits |= base[0]
    else if (Object.hasOwn(EXTRA_FLAGS, flag)) bits |= EXTRA_FLAGS[flag]
  }
  return bits
}

export const is_known_flag = (flag) =>
  BASE_FLAGS.some(([, name]) => name === flag) || Object.hasOwn(EXTRA_FLAGS, flag)

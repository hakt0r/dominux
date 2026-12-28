import { assert, test } from 'test:runner'
import { AD_TYPE, parse_eir } from '../src/bt/eir.js'

const B = (...values) => Uint8Array.from(values)
const ad = (type, ...data) => [data.length + 1, type, ...data]
const pack = (...parts) => Uint8Array.from(parts.flat())

const BASE = '-0000-1000-8000-00805f9b34fb'
const UUID_A2DP = `0000110b${BASE}`
const UUID_HID = `00001124${BASE}`
const UUID_HR = `0000180d${BASE}`
const UUID_128 = '00112233-4455-6677-8899-aabbccddeeff'
const UUID_128_WIRE = [0xff, 0xee, 0xdd, 0xcc, 0xbb, 0xaa, 0x99, 0x88, 0x77, 0x66, 0x55, 0x44, 0x33, 0x22, 0x11, 0x00]

const full_eir = () =>
  pack(
    ad(AD_TYPE.FLAGS, 0x06),
    ad(AD_TYPE.COMPLETE_NAME, ...new TextEncoder().encode('dominux')),
    ad(AD_TYPE.TX_POWER, 0xfc),
    ad(AD_TYPE.CLASS_OF_DEVICE, 0x18, 0x04, 0x24),
    ad(AD_TYPE.UUID16_COMPLETE, 0x0b, 0x11, 0x24, 0x11),
    ad(AD_TYPE.UUID32_COMPLETE, 0x78, 0x56, 0x34, 0x12),
    ad(AD_TYPE.UUID128_COMPLETE, ...UUID_128_WIRE),
    ad(AD_TYPE.MANUFACTURER, 0x4c, 0x00, 0xaa, 0xbb),
    ad(AD_TYPE.SERVICE_DATA_16, 0x0d, 0x18, 0x40),
    ad(AD_TYPE.APPEARANCE, 0xc0, 0x03),
    ad(AD_TYPE.LE_ADDRESS, 0x66, 0x55, 0x44, 0x33, 0x22, 0x11, 0x01),
    ad(0xfe, 0x01, 0x02, 0x03),
    [0, 0, 0],
  )

await test('parse_eir decodes hand-built EIR fields and preserves unknown elements', () => {
  const parsed = parse_eir(full_eir())
  assert.ok(!(parsed instanceof Error), parsed?.message)
  assert.equal(parsed.flags, 0x06)
  assert.equal(parsed.name_complete, 'dominux')
  assert.equal(parsed.name_short, null)
  assert.equal(parsed.name, 'dominux')
  assert.equal(parsed.tx_power, -4)
  assert.equal(parsed.device_class, 0x240418)
  assert.deepEqual(parsed.uuids16, [UUID_A2DP, UUID_HID])
  assert.deepEqual(parsed.uuids32, [`12345678${BASE}`])
  assert.deepEqual(parsed.uuids128, [UUID_128])
  assert.equal(parsed.manufacturer_data.length, 1)
  assert.equal(parsed.manufacturer_data[0].id, 0x004c)
  assert.deepEqual([...parsed.manufacturer_data[0].data], [0xaa, 0xbb])
  assert.equal(parsed.service_data.length, 1)
  assert.equal(parsed.service_data[0].uuid, UUID_HR)
  assert.deepEqual([...parsed.service_data[0].data], [0x40])
  assert.equal(parsed.appearance, 0x03c0)
  assert.deepEqual(parsed.le_address, { address: '11:22:33:44:55:66', address_type: 1 })
  assert.equal(parsed.unknown.length, 1)
  assert.equal(parsed.unknown[0].type, 0xfe)
  assert.deepEqual([...parsed.unknown[0].data], [0x01, 0x02, 0x03])
})

await test('parse_eir falls back from complete to short name and keeps both when present', () => {
  const short_only = parse_eir(pack(ad(AD_TYPE.SHORT_NAME, ...new TextEncoder().encode('Kbd'))))
  assert.equal(short_only.name_short, 'Kbd')
  assert.equal(short_only.name_complete, null)
  assert.equal(short_only.name, 'Kbd')
  const both = parse_eir(pack(
    ad(AD_TYPE.SHORT_NAME, ...new TextEncoder().encode('Kbd')),
    ad(AD_TYPE.COMPLETE_NAME, ...new TextEncoder().encode('Keyboard')),
  ))
  assert.equal(both.name_short, 'Kbd')
  assert.equal(both.name_complete, 'Keyboard')
  assert.equal(both.name, 'Keyboard')
})

await test('parse_eir decodes incomplete UUID lists and 32/128-bit service data', () => {
  const parsed = parse_eir(pack(
    ad(AD_TYPE.UUID16_INCOMPLETE, 0x08, 0x11),
    ad(AD_TYPE.UUID32_INCOMPLETE, 0x01, 0x02, 0x03, 0x04),
    ad(AD_TYPE.UUID128_INCOMPLETE, ...UUID_128_WIRE),
    ad(AD_TYPE.SERVICE_DATA_32, 0x78, 0x56, 0x34, 0x12, 0x01, 0x02),
    ad(AD_TYPE.SERVICE_DATA_128, ...UUID_128_WIRE, 0x09),
  ))
  assert.deepEqual(parsed.uuids16, [`00001108${BASE}`])
  assert.deepEqual(parsed.uuids32, [`04030201${BASE}`])
  assert.deepEqual(parsed.uuids128, [UUID_128])
  assert.equal(parsed.service_data.length, 2)
  assert.equal(parsed.service_data[0].uuid, `12345678${BASE}`)
  assert.deepEqual([...parsed.service_data[0].data], [0x01, 0x02])
  assert.equal(parsed.service_data[1].uuid, UUID_128)
  assert.deepEqual([...parsed.service_data[1].data], [0x09])
})

await test('parse_eir handles empty input, zero padding and multiple manufacturer records', () => {
  const empty = parse_eir(new Uint8Array(0))
  assert.equal(empty.flags, null)
  assert.equal(empty.name, null)
  assert.deepEqual(empty.uuids16, [])
  const padded = parse_eir(pack(ad(AD_TYPE.FLAGS, 0x02), [0], ad(AD_TYPE.COMPLETE_NAME, 0x41)))
  assert.equal(padded.flags, 0x02)
  assert.equal(padded.name, null, 'padding ends the EIR record')
  const vendors = parse_eir(pack(
    ad(AD_TYPE.MANUFACTURER, 0x01, 0x00, 0xaa),
    ad(AD_TYPE.MANUFACTURER, 0x4c, 0x00, 0xbb),
  ))
  assert.deepEqual(vendors.manufacturer_data.map((entry) => entry.id), [0x0001, 0x004c])
  assert.deepEqual(vendors.manufacturer_data.map((entry) => [...entry.data]), [[0xaa], [0xbb]])
})

await test('parse_eir decodes signed TX power boundaries', () => {
  assert.equal(parse_eir(pack(ad(AD_TYPE.TX_POWER, 0x7f))).tx_power, 127)
  assert.equal(parse_eir(pack(ad(AD_TYPE.TX_POWER, 0x80))).tx_power, -128)
  assert.equal(parse_eir(pack(ad(AD_TYPE.TX_POWER, 0xff))).tx_power, -1)
})

await test('parse_eir rejects non-bytes, truncated elements and malformed known fields', () => {
  assert.ok(parse_eir('nope') instanceof Error)
  assert.ok(parse_eir(B(0x03, 0x09, 0x61)) instanceof Error)
  assert.ok(parse_eir(pack(ad(AD_TYPE.UUID16_COMPLETE, 0x0b))) instanceof Error)
  assert.ok(parse_eir(pack(ad(AD_TYPE.UUID32_COMPLETE, 0x78, 0x56, 0x34))) instanceof Error)
  assert.ok(parse_eir(pack(ad(AD_TYPE.UUID128_COMPLETE, 1, 2, 3))) instanceof Error)
  assert.ok(parse_eir(pack(ad(AD_TYPE.MANUFACTURER, 0x4c))) instanceof Error)
  assert.ok(parse_eir(pack(ad(AD_TYPE.SERVICE_DATA_16, 0x0d))) instanceof Error)
  assert.ok(parse_eir(pack(ad(AD_TYPE.APPEARANCE, 0x01))) instanceof Error)
  assert.ok(parse_eir(pack(ad(AD_TYPE.LE_ADDRESS, 1, 2, 3))) instanceof Error)
})

import { test, assert } from 'test:runner'
import { create_icon_backend, create_stub_backend, ICON_BACKEND_ABI, NO_BACKEND } from '../src/icon/backend.js'
import { create_decoder, decode_bytes } from '../src/icon/decode.js'
import { sniff, sniff_format } from '../src/icon/format.js'

const encoder = new TextEncoder()
const XPM = `/* XPM */
static char * x[] = {
"2 1 2 1",
"a c #ff0000",
"b c #00ff00",
"ab"
};`

test('format sniffing covers PNG, JPEG, SVG, XPM and unknown bytes', () => {
  assert.equal(sniff(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'png')
  assert.equal(sniff(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0])), 'jpeg')
  assert.equal(sniff(encoder.encode('<?xml version="1.0"?><svg xmlns="x"/>')), 'svg')
  assert.equal(sniff(encoder.encode(XPM)), 'xpm')
  assert.equal(sniff(encoder.encode('! XPM2')), 'xpm')
  assert.equal(sniff(encoder.encode('hello')), null)
  assert.equal(sniff(new Uint8Array(0)), null)
  assert.equal(sniff_format, sniff)
})

test('the decode facade decodes XPM in JS and scales to the target', async () => {
  const icon = await decode_bytes(XPM, { target: 1 })
  assert.equal(icon.format, 'xpm')
  assert.equal(icon.width, 1)
  assert.equal(icon.height, 1)
  assert.deepEqual([...icon.rgba], [128, 128, 0, 255])
})

test('the decode facade delegates raster formats to an injected native decoder', async () => {
  const seen = []
  const native = async (bytes, options) => {
    seen.push({ bytes, options })
    return { width: 4, height: 4, rgba: new Uint8Array(4 * 4 * 4).fill(200) }
  }
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const decoded = await decode_bytes(bytes, { native, target: 2 })
  assert.equal(decoded.format, 'png')
  assert.equal(decoded.width, 2)
  assert.equal(decoded.height, 2)
  assert.equal(seen.length, 1)
  assert.equal(seen[0].options.format, 'png')
  assert.equal(seen[0].bytes, bytes)
})

test('a missing native decoder and bad input are error values', async () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0])
  const missing = await decode_bytes(jpeg, { native: false })
  assert.ok(missing instanceof Error)
  assert.equal(missing.message, NO_BACKEND)
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  assert.ok((await decode_bytes(png)) instanceof Error)
  assert.ok((await decode_bytes(new Uint8Array(0))) instanceof Error)
  assert.ok((await decode_bytes(encoder.encode('not an image'))) instanceof Error)
  assert.ok((await decode_bytes(encoder.encode(XPM), { max_side: 1 })) instanceof Error)
  assert.ok((await decode_bytes(encoder.encode(XPM), { max_bytes: 4 })) instanceof Error)
  const broken = await decode_bytes(png, { native: async () => new Error('decode failed') })
  assert.ok(broken instanceof Error)
  const malformed = await decode_bytes(png, { native: async () => ({ width: 2, height: 2, rgba: new Uint8Array(1) }) })
  assert.ok(malformed instanceof Error)
})

test('the icon backend stub reports unavailable and validates the ABI', async () => {
  const stub = create_stub_backend()
  assert.equal(stub.available, false)
  assert.equal(stub.version, ICON_BACKEND_ABI)
  assert.ok((await stub.decode(new Uint8Array(1))) instanceof Error)
  const good = create_icon_backend({
    native: { abi: () => 1, decode_rgba: async () => ({ width: 1, height: 1, rgba: [1, 2, 3, 4] }) },
  })
  assert.equal(good.available, true)
  const icon = await good.decode(new Uint8Array(1))
  assert.equal(icon.width, 1)
  assert.deepEqual([...icon.rgba], [1, 2, 3, 4])
  const wrong = create_icon_backend({
    native: { abi: () => 2, decode: async () => ({ width: 1, height: 1, rgba: [1, 2, 3, 4] }) },
  })
  assert.equal(wrong.available, false)
  assert.ok((await wrong.decode(new Uint8Array(1))) instanceof Error)
})

test('create_decoder exposes its backend and accepts a backend object', async () => {
  const calls = []
  const backend = create_icon_backend({
    native: {
      decode: async (bytes, options) => {
        calls.push(options.format)
        return { width: 1, height: 1, rgba: Uint8Array.from([9, 8, 7, 6]) }
      },
    },
  })
  const decoder = create_decoder({ backend })
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0])
  const icon = await decoder.decode_bytes(jpeg, { target: 1 })
  assert.deepEqual(calls, ['jpeg'])
  assert.deepEqual([...icon.rgba], [9, 8, 7, 6])
  assert.equal(decoder.backend, backend)
})

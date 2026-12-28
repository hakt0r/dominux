import { assert, test } from 'test:runner'
import {
  base64_encode,
  bmp_data_uri,
  data_uri,
  encode_bmp,
  encode_png,
  png_data_uri,
  svg_data_uri,
} from '../src/icon/uri.js'

const icon = () => ({
  width: 2,
  height: 2,
  rgba: Uint8Array.from([
    255,
    0,
    0,
    255,
    0,
    255,
    0,
    128,
    0,
    0,
    255,
    0,
    10,
    20,
    30,
    255,
  ]),
})

const ascii = (bytes) => String.fromCharCode(...bytes)

test('base64_encode matches RFC 4648 vectors without padding bugs', () => {
  const enc = new TextEncoder()
  assert.equal(base64_encode(new Uint8Array(0)), '')
  assert.equal(base64_encode(enc.encode('f')), 'Zg==')
  assert.equal(base64_encode(enc.encode('fo')), 'Zm8=')
  assert.equal(base64_encode(enc.encode('foo')), 'Zm9v')
  assert.equal(base64_encode(enc.encode('foobar')), 'Zm9vYmFy')
  assert.equal(data_uri('text/plain', enc.encode('hi')), 'data:text/plain;base64,aGk=')
})

test('BMP encoding carries a V4 header, bottom-up BGRA pixels and alpha', () => {
  const bytes = encode_bmp(icon())
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  assert.equal(ascii(bytes.subarray(0, 2)), 'BM')
  assert.equal(view.getUint32(2, true), bytes.length)
  assert.equal(view.getUint32(10, true), 122)
  assert.equal(view.getUint32(14, true), 108)
  assert.equal(view.getInt32(18, true), 2)
  assert.equal(view.getInt32(22, true), 2)
  assert.equal(view.getUint16(28, true), 32)
  assert.equal(view.getUint32(30, true), 3)
  assert.equal(view.getUint32(54, true), 0x00ff0000)
  assert.equal(view.getUint32(58, true), 0x0000ff00)
  assert.equal(view.getUint32(62, true), 0x000000ff)
  assert.equal(view.getUint32(66, true), 0xff000000)
  assert.equal(bytes.length, 122 + 16)
  assert.deepEqual([...bytes.slice(122, 126)], [255, 0, 0, 0], 'bottom-left is blue pixel BGRA')
  assert.deepEqual([...bytes.slice(126, 130)], [30, 20, 10, 255])
  assert.deepEqual([...bytes.slice(130, 134)], [0, 0, 255, 255])
  assert.deepEqual([...bytes.slice(134, 138)], [0, 255, 0, 128])
  const uri = bmp_data_uri(icon())
  assert.ok(uri.startsWith('data:image/bmp;base64,'))
  assert.equal(uri, `data:image/bmp;base64,${base64_encode(bytes)}`)
})

test('PNG encoding emits signature, IHDR, IDAT and IEND chunks', () => {
  const bytes = encode_png(icon())
  assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const ihdr_len = view.getUint32(8, false)
  assert.equal(ihdr_len, 13)
  assert.equal(ascii(bytes.subarray(12, 16)), 'IHDR')
  assert.equal(view.getUint32(16, false), 2)
  assert.equal(view.getUint32(20, false), 2)
  assert.equal(bytes[24], 8)
  assert.equal(bytes[25], 6)
  const idat_len = view.getUint32(33, false)
  assert.equal(ascii(bytes.subarray(37, 41)), 'IDAT')
  const iend_at = 45 + idat_len
  assert.equal(ascii(bytes.subarray(iend_at + 4, iend_at + 8)), 'IEND')
  assert.equal(bytes.length, iend_at + 12)
  assert.ok(png_data_uri(icon()).startsWith('data:image/png;base64,iVBORw0KGgo'))
})

test('SVG data URIs use base64 and invalid icons stay null', () => {
  const uri = svg_data_uri('<svg xmlns="http://www.w3.org/2000/svg"/>')
  assert.ok(uri.startsWith('data:image/svg+xml;base64,'))
  assert.equal(svg_data_uri(''), null)
  assert.equal(encode_bmp(null), null)
  assert.equal(encode_png({ width: 0, height: 2, rgba: new Uint8Array(0) }), null)
  assert.equal(bmp_data_uri({ width: 1, height: 1, rgba: new Uint8Array(0) }), null)
})

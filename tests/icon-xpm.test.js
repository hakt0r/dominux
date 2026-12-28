import { assert, test } from 'test:runner'
import { parse_xpm } from '../src/icon/xpm.js'
import { sniff } from '../src/icon/format.js'

const fixture = (rows) =>
  `/* XPM */
static char * icon_xpm[] = {
"2 2 3 1",
"  c None",
"r c #ff0000",
"g c #008000",
" r",
"gr"
};`

const bytes = (text) => new TextEncoder().encode(text)

test('xpm parses transparent and hex colors into straight RGBA', () => {
  const icon = parse_xpm(fixture())
  assert.equal(icon.width, 2)
  assert.equal(icon.height, 2)
  assert.equal(icon.rgba.length, 16)
  assert.deepEqual([...icon.rgba.slice(0, 4)], [0, 0, 0, 0])
  assert.deepEqual([...icon.rgba.slice(4, 8)], [255, 0, 0, 255])
  assert.deepEqual([...icon.rgba.slice(8, 12)], [0, 128, 0, 255])
  assert.deepEqual([...icon.rgba.slice(12, 16)], [255, 0, 0, 255])
})

test('xpm accepts bytes and multi-character keys', () => {
  const text = `/* XPM */
static char * x[] = {
"1 1 1 2",
".a c #336699",
".a"
};`
  const icon = parse_xpm(bytes(text))
  assert.deepEqual([...icon.rgba], [0x33, 0x66, 0x99, 255])
  assert.equal(sniff(bytes(text)), 'xpm')
})

test('xpm supports 12-bit hex and named colors', () => {
  const text = `static char * x[] = {
"2 1 2 1",
"a c #f00",
"b c white",
"ab"
};`
  const icon = parse_xpm(text)
  assert.deepEqual([...icon.rgba.slice(0, 4)], [255, 0, 0, 255])
  assert.deepEqual([...icon.rgba.slice(4, 8)], [255, 255, 255, 255])
})

test('xpm2 raw format without quotes is parsed too', () => {
  const text = `! XPM2
2 1 2 1
a c #ff0000
b c #0000ff
ab`
  const icon = parse_xpm(text)
  assert.equal(icon.width, 2)
  assert.deepEqual([...icon.rgba.slice(0, 8)], [255, 0, 0, 255, 0, 0, 255, 255])
})

test('xpm rejects malformed, mismatched and oversized images', () => {
  assert.equal(parse_xpm('not xpm'), null)
  assert.equal(parse_xpm('static char * x[] = { "2 1 1 1", "a c #fff", "a" };'), null)
  assert.equal(parse_xpm('static char * x[] = { "1 1 1 1", "a c bogus", "a" };'), null)
  assert.equal(parse_xpm('static char * x[] = { "0 1 1 1", "a c #fff", "" };'), null)
  assert.equal(parse_xpm(`static char * x[] = { "600 1 1 1", "a c #fff", "${'a'.repeat(600)}" };`), null)
  assert.equal(parse_xpm(`static char * x[] = { "1 1 1 1", "a c #fff", "a" };`, { max_pixels: 0 }), null)
})

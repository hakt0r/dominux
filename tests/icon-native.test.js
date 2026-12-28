// icon-native — real libdominux-icon.so.1 (stb_image + nanosvg) fixtures and
// the pure-JS fallback boundary for PNG/XPM.

import { test, assert } from 'test:runner'
import { resolve_path } from '../src/backend/native.js'
import {
  DXICON,
  ICON_ALIASES,
  ICON_ENV,
  ICON_LIBRARY,
  ICON_SYMBOLS,
  open_icon_backend,
} from '../src/backend/icon.js'
import { create_decoder, decode_bytes } from '../src/icon/decode.js'
import { sniff } from '../src/icon/format.js'
import { create_theme_resolver } from '../src/icon/theme.js'
import { encode_bmp, encode_png } from '../src/icon/uri.js'

const DECODER = new TextDecoder()
const ENCODER = new TextEncoder()

const decode_base64 = (text) => {
  const table = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  const clean = text.replace(/=+$/, '')
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4))
  let bits = 0
  let value = 0
  let at = 0
  for (const char of clean) {
    const index = table.indexOf(char)
    if (index < 0) continue
    value = (value << 6) | index
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out[at++] = (value >> bits) & 0xff
    }
  }
  return out.subarray(0, at)
}

const JPEG = decode_base64(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/2wBDAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/wAARCAACAAIDAREAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD+g79gP4V/DDXv2Ev2Kdc1z4ceAtZ1rWf2Sf2cNV1jWNV8H+HtR1TVdU1H4O+DbzUNS1LULzTpru+v767mmury8uppbi6uJZJ55HldmP8AyH/tPc4zfgv9pV+0M4O4OzTMeE+EeE/pyfSz4a4W4W4ax2JyLhzhrhzIvHzj/K8k4fyDI8rq4XLMmyTJsswuFy7Ksqy7C4bAZdgMNQwmEoUcPRp04/Q4X6PvgL4hYXDcf8f+CPhDxxx3xxh6PGHGvGvGHhrwZxNxbxhxbxNTjnXEfFPFPEedZLjc44g4j4gzjG4zNs7zvNsZi8zzXM8Xisfj8ViMViKtWf8A/9k=',
)
const GIF = decode_base64('R0lGODdhAgACAIEAAP//AAD/AP8AAAAA/ywAAAAAAgACAAAIBwAFBBgAICAAOw==')
const BMP = decode_base64('Qk1GAAAAAAAAADYAAAAoAAAAAgAAAAIAAAABABgAAAAAABAAAADEDgAAxA4AAAAAAAAAAAAA/wAAAP//AAAAAP8A/wAAAA==')
const SVG = ENCODER.encode('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4" viewBox="0 0 4 4"><rect width="4" height="4" fill="#ff0000"/></svg>')

const pixel = (icon, x, y) => {
  const at = (y * icon.width + x) * 4
  return [...icon.rgba.slice(at, at + 4)]
}

const near = (actual, expected, tolerance = 24) =>
  actual.every((value, index) => Math.abs(value - expected[index]) <= tolerance)

const library_available = async () =>
  (await resolve_path(ICON_LIBRARY, {
    env: ICON_ENV,
    aliases: ICON_ALIASES,
    get_env: () => null,
    dirs: ['native', 'projects/dominux/native'],
  })) !== null

test('the icon symbol table keeps the dxicon_* flat ABI names', () => {
  assert.equal(ICON_LIBRARY, 'libdominux-icon.so.1')
  assert.equal(Object.keys(ICON_SYMBOLS).length, 6)
  assert.deepEqual(ICON_SYMBOLS.decode, ['dxicon_decode', 'i32(ptr,i32,str,i32,i32,i32)'])
  assert.deepEqual(ICON_SYMBOLS.data, ['dxicon_data', 'ptr()'])
  assert.equal(DXICON.OK, 0)
  assert.ok(DXICON.LIMIT < 0)
})

test('a missing icon library returns an Error value', async () => {
  const opened = await open_icon_backend({
    open_native: async () => new Error('missing'),
  })
  assert.ok(opened instanceof Error)
  const mismatch = await open_icon_backend({
    open_native: async () => ({
      lib: { close: async () => {} },
      path: null,
      symbols: { abi: () => 2 },
    }),
  })
  assert.ok(mismatch instanceof Error)
  assert.match(mismatch.message, /ABI mismatch/)
})

test('the native decoder decodes JPEG, GIF, BMP and SVG fixtures', async () => {
  if (!(await library_available())) return
  const backend = await open_icon_backend({})
  assert.ok(!(backend instanceof Error), backend?.message)
  assert.equal(backend.abi, 1)
  try {
    const jpeg = await backend.decode(JPEG, { format: 'jpeg' })
    assert.ok(!(jpeg instanceof Error), jpeg?.message)
    assert.equal(jpeg.width, 2)
    assert.equal(jpeg.height, 2)
    assert.ok(near(pixel(jpeg, 0, 0), [255, 0, 0, 255], 40), 'top-left red')
    assert.ok(near(pixel(jpeg, 1, 0), [0, 255, 0, 255], 40), 'top-right green')
    assert.ok(near(pixel(jpeg, 0, 1), [0, 0, 255, 255], 40), 'bottom-left blue')
    assert.ok(near(pixel(jpeg, 1, 1), [255, 255, 0, 255], 40), 'bottom-right yellow')

    const gif = await backend.decode(GIF, { format: 'gif' })
    assert.ok(!(gif instanceof Error), gif?.message)
    assert.equal(gif.width, 2)
    assert.equal(gif.height, 2)
    assert.deepEqual(pixel(gif, 0, 0), [255, 0, 0, 255])
    assert.deepEqual(pixel(gif, 1, 0), [0, 255, 0, 255])
    assert.deepEqual(pixel(gif, 0, 1), [0, 0, 255, 255])
    assert.deepEqual(pixel(gif, 1, 1), [255, 255, 0, 255])

    const bmp = await backend.decode(BMP, { format: 'bmp' })
    assert.ok(!(bmp instanceof Error), bmp?.message)
    assert.equal(bmp.width, 2)
    assert.equal(bmp.height, 2)
    assert.deepEqual(pixel(bmp, 0, 0), [255, 0, 0, 255])
    assert.deepEqual(pixel(bmp, 1, 0), [0, 255, 0, 255])
    assert.deepEqual(pixel(bmp, 0, 1), [0, 0, 255, 255])
    assert.deepEqual(pixel(bmp, 1, 1), [255, 255, 0, 255])

    const svg = await backend.decode(SVG, { format: 'svg', target: 4 })
    assert.ok(!(svg instanceof Error), svg?.message)
    assert.equal(svg.width, 4)
    assert.equal(svg.height, 4)
    assert.deepEqual(pixel(svg, 1, 2), [255, 0, 0, 255])

    const small = await backend.decode(SVG, { format: 'svg', target: 2 })
    assert.ok(!(small instanceof Error), small?.message)
    assert.equal(small.width, 2)
    assert.equal(small.height, 2)
    assert.deepEqual(pixel(small, 0, 0), [255, 0, 0, 255])
  } finally {
    await backend.unload()
  }
})

test('the native decoder rejects malformed input and limit violations', async () => {
  if (!(await library_available())) return
  const decoder = create_decoder({})
  const bad_jpeg = await decoder.decode_bytes(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))
  assert.ok(bad_jpeg instanceof Error)
  const too_wide = await decoder.decode_bytes(BMP, { format: 'bmp', max_side: 1 })
  assert.ok(too_wide instanceof Error)
  const unknown = await decoder.decode_bytes(ENCODER.encode('not an image'))
  assert.ok(unknown instanceof Error)
  const empty = await decoder.decode_bytes(new Uint8Array(0))
  assert.ok(empty instanceof Error)
})

test('decode_bytes uses native codecs by default and pure JS stays for PNG/XPM', async () => {
  if (!(await library_available())) return
  const jpeg = await decode_bytes(JPEG, { target: 2 })
  assert.ok(!(jpeg instanceof Error), jpeg?.message)
  assert.equal(jpeg.format, 'jpeg')
  assert.equal(jpeg.width, 2)
  assert.equal(jpeg.height, 2)
  assert.ok(near(pixel(jpeg, 0, 0), [255, 0, 0, 255], 40))

  const gif = await decode_bytes(GIF, { target: 2 })
  assert.equal(gif.format, 'gif')
  assert.equal(gif.width, 2)

  const svg = await decode_bytes(SVG, { target: 4 })
  assert.equal(svg.format, 'svg')
  assert.equal(svg.width, 4)
  assert.deepEqual(pixel(svg, 0, 0), [255, 0, 0, 255])

  const bmpBytes = encode_bmp({
    width: 2,
    height: 2,
    rgba: Uint8Array.from([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 0, 255]),
  })
  const bmp = await decode_bytes(bmpBytes)
  assert.equal(bmp.format, 'bmp')
  assert.deepEqual(pixel(bmp, 0, 0), [255, 0, 0, 255])

  const pngBytes = encode_png({
    width: 1,
    height: 1,
    rgba: Uint8Array.from([10, 20, 30, 255]),
  })
  const png = await decode_bytes(pngBytes)
  assert.ok(!(png instanceof Error), png?.message)
  assert.equal(png.format, 'png')
  assert.deepEqual([...png.rgba], [10, 20, 30, 255])

  const xpm = '/* XPM */\nstatic char * x[] = {\n"1 1 1 1",\n"a c #112233",\n"a"\n};'
  const pure = await decode_bytes(ENCODER.encode(xpm))
  assert.equal(pure.format, 'xpm')
  assert.deepEqual([...pure.rgba], [0x11, 0x22, 0x33, 255])
})

test('the theme resolver decodes SVG and JPEG icons through the native default', async () => {
  if (!(await library_available())) return
  const files = new Map()
  const fs = {
    stat: async (path) => {
      const entry = files.get(path)
      return entry === undefined ? null : { isFile: () => true, mtimeMs: 100 }
    },
    read: async (path) => {
      const entry = files.get(path)
      if (entry === undefined) throw new Error(`ENOENT ${path}`)
      return entry.data
    },
  }
  files.set('/custom/icons/app.svg', { data: SVG })
  files.set('/custom/icons/app.jpg', { data: JPEG })
  const resolver = create_theme_resolver({
    home: '/home/u',
    xdg_data_home: '/home/u/.local/share',
    xdg_data_dirs: '/usr/share',
    stat: fs.stat,
    readFile: fs.read,
  })
  const svg = await resolver.resolve('app', { themePath: '/custom/icons', target: 4, scale: 1 })
  assert.equal(svg.format, 'svg')
  assert.equal(svg.width, 4)
  assert.deepEqual(pixel(svg, 0, 0), [255, 0, 0, 255])
  const jpg = await resolver.resolve('/custom/icons/app.jpg', { target: 2, scale: 1 })
  assert.equal(jpg.format, 'jpeg')
  assert.equal(jpg.width, 2)
  assert.equal(sniff(SVG), 'svg')
  assert.equal(DECODER.decode(SVG).includes('<svg'), true)
})

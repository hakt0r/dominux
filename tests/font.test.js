// font — the TrueType rasterizer against the bundled SauceCodePro Nerd Font.
// No X, no display: bytes in, coverage and BGRA pixels out.

import { assert, test } from 'test:runner'
import { readFile } from 'rt:io'
import { load_font } from '../src/bar/font/index.js'

const FONT_URL = new URL('../contrib/bundle/fonts/SauceCodeProNerdFontMono-Regular.ttf', import.meta.url)
const SIZE = 13
const font = load_font(await readFile(FONT_URL.pathname))

const BGRA_BACKGROUND = [30, 20, 10, 255]

const frame_of = (width, height) => {
  const frame = new Uint8Array(width * height * 4)
  for (let at = 0; at < frame.length; at += 4) {
    frame[at] = BGRA_BACKGROUND[0]
    frame[at + 1] = BGRA_BACKGROUND[1]
    frame[at + 2] = BGRA_BACKGROUND[2]
    frame[at + 3] = BGRA_BACKGROUND[3]
  }
  return frame
}

const pixel_of = (frame, width, x, y) => Array.from(frame.subarray((y * width + x) * 4, (y * width + x) * 4 + 4))

const count_changed = (before, after) => {
  let changed = 0
  for (let at = 0; at < before.length; at++) if (before[at] !== after[at]) changed += 1
  return changed
}

test('font metrics are sane', () => {
  assert.ok(!(font instanceof Error), `load_font failed: ${font.message}`)
  const metrics = font.metrics(SIZE)
  assert.ok(metrics.ascent > 0)
  assert.ok(metrics.units_per_em >= 1000 && metrics.units_per_em <= 2048)
})

test('measure scales with text and mono advances agree', () => {
  assert.ok(font.measure('M', SIZE).width > 0)
  const advance = (character) => font.glyph(character.codePointAt(0), SIZE).advance
  assert.equal(advance('i'), advance('M'))
  assert.equal(advance('M'), advance('0'))
  assert.ok(font.measure('MMM', SIZE).width > font.measure('M', SIZE).width)
})

test('drawing A changes pixels only inside its box', () => {
  const width = 40
  const height = 24
  const before = frame_of(width, height)
  const frame = before.slice()
  const glyph = font.glyph('A'.codePointAt(0), SIZE)
  const result = font.draw(frame, { text: 'A', x: 10, y: 2, size: SIZE, color: [255, 255, 255], width, height })
  assert.ok(result.width > 0)
  assert.ok(count_changed(before, frame) > 4)
  const left = 10 + glyph.left
  const top = 2 + font.metrics(SIZE).ascent - glyph.top
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const inside = x >= left && x < left + glyph.width && y >= top && y < top + glyph.height
      if (inside) continue
      assert.deepEqual(pixel_of(frame, width, x, y), pixel_of(before, width, x, y))
    }
  }
})

test('space advances without painting', () => {
  const glyph = font.glyph(0x20, SIZE)
  assert.ok(glyph !== null)
  assert.ok(glyph.advance > 0)
  assert.equal(glyph.coverage.every((value) => value === 0), true)
})

test('a Nerd Font private-use glyph has coverage', () => {
  const candidates = [0xe0b0, 0xf0173]
  const glyph = candidates.map((code) => font.glyph(code, SIZE)).find((ink) =>
    ink !== null && ink.coverage.some((value) => value > 0)
  )
  assert.ok(glyph !== undefined, 'font exposes no private-use glyph')
  assert.ok(glyph.width > 0 && glyph.height > 0)
})

test('an unmapped codepoint renders nothing and does not throw', () => {
  assert.equal(font.glyph(0x0378, SIZE), null)
  const width = 20
  const height = 20
  const before = frame_of(width, height)
  const frame = before.slice()
  const result = font.draw(frame, { text: '\u0378', x: 2, y: 2, size: SIZE, width, height })
  assert.equal(result.drawn, 0)
  assert.equal(count_changed(before, frame), 0)
})

test('draw stops at max_width', () => {
  const width = 80
  const height = 24
  const frame = frame_of(width, height)
  const result = font.draw(frame, { text: 'MMMM', x: 4, y: 2, size: SIZE, max_width: 20, width, height })
  assert.ok(result.width <= 20)
})

test('load_font rejects a bogus buffer with an Error', () => {
  assert.ok(load_font(new Uint8Array(8)) instanceof Error)
  assert.ok(load_font(new Uint8Array(64)) instanceof Error)
})

test('load_font copies an owned view out before its source can be released', async () => {
  const handle = await readFile(FONT_URL.pathname)
  const bytes = handle.slice()
  if (typeof handle.release === 'function') handle.release()
  let retained = 0
  bytes.retain = () => {
    retained += 1
    return bytes.slice()
  }
  const face = load_font(bytes)
  assert.ok(!(face instanceof Error), `load_font failed: ${face.message}`)
  assert.equal(retained, 1, 'load_font detaches an owned view')
  bytes.fill(0)
  assert.ok(face.measure('W', 28).width > 0, 'the detached face survives its source being overwritten')
  const ink = face.glyph('W'.codePointAt(0), 28)
  assert.ok(ink !== null && ink.width > 0 && ink.height > 0, 'a late glyph lookup still has an outline')
})

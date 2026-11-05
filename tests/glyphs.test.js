// glyphs — atlas deduplication and rectangle reuse.

import { test, assert } from 'test:runner'
import { ensure_atlas, upload_glyph, release_glyph } from '../src/backend/glyphs.js'

const fake_state = () => {
  const uploads = []
  const renderer = {
    image: (width, height) => ({ width, height }),
    upload: async (image, area) => { uploads.push(area) },
    queue: () => {},
  }
  return { state: { backend: { renderer } }, uploads }
}

const glyph = (bitmap) => ({ width: 2, height: 2, stride: 2, bitmap: Uint8Array.from(bitmap), atlas: null })

await test('identical glyph bitmaps share one atlas rect and upload once', () => {
  const { state, uploads } = fake_state()
  const glyphset = { glyphs: new Map() }
  const first = glyph([0xff, 0x00, 0x00, 0xff])
  const second = glyph([0xff, 0x00, 0x00, 0xff])

  const a = upload_glyph(state, glyphset, 1, first)
  const b = upload_glyph(state, glyphset, 2, second)
  assert.ok(a !== null && b !== null, 'both glyphs got an atlas rect')
  assert.equal(a.x, b.x, 'the shared rect starts at the same x')
  assert.equal(a.y, b.y, 'the shared rect starts at the same y')
  assert.equal(uploads.length, 1, 'the bitmap was uploaded once')
})

await test('releasing the last reference returns the rect to the free list', () => {
  const { state, uploads } = fake_state()
  const glyphset = { glyphs: new Map() }
  const first = glyph([0xff, 0x00, 0x00, 0xff])
  const second = glyph([0xff, 0x00, 0x00, 0xff])
  const firstRect = upload_glyph(state, glyphset, 1, first)
  upload_glyph(state, glyphset, 2, second)

  release_glyph(state, first)
  assert.ok(state.backend.glyphAtlas.entries.size === 1, 'the shared entry survives one release')
  release_glyph(state, second)
  assert.equal(state.backend.glyphAtlas.entries.size, 0, 'the entry dies with its last reference')
  assert.equal(state.backend.glyphAtlas.free.length, 1, 'the rect is reusable')

  const third = glyph([0x0f, 0xf0, 0xf0, 0x0f])
  const reused = upload_glyph(state, glyphset, 3, third)
  assert.equal(reused.x, firstRect.x, 'the freed rect is reused')
  assert.equal(reused.y, firstRect.y, 'the freed rect is reused')
  assert.equal(uploads.length, 2, 'the new bitmap is uploaded once')
})

await test('the atlas flips the bottom-up glyph image to top-down rows', () => {
  const { state, uploads } = fake_state()
  const glyphset = { glyphs: new Map() }
  const source = { width: 2, height: 2, stride: 2, bitmap: Uint8Array.from([1, 2, 3, 4]), atlas: null }
  upload_glyph(state, glyphset, 1, source)
  const alpha = [...uploads[0].bytes].filter((_, index) => index % 4 === 3)
  assert.deepEqual(alpha, [3, 4, 1, 2], 'the first protocol row lands on the bottom atlas row')
})

import { assert, test } from 'test:runner'
import { env, readFile } from 'rt:io'
import { create_typeface, font_candidates, typeface_size } from '../src/bar/typeface.js'
import { ATLAS_CELL, ATLAS_COLUMNS, atlas_dimensions, create_atlas } from '../src/bar/atlas.js'

const FONT_URL = new URL('../contrib/bundle/fonts/SauceCodeProNerdFontMono-Regular.ttf', import.meta.url)
const FACE = 'SauceCodeProNerdFontMono-Regular.ttf'

const count_changed = (before, after) => {
  let changed = 0
  for (let at = 0; at < before.length; at++) if (before[at] !== after[at]) changed += 1
  return changed
}

await test('font candidates cover the installed user font and the bundled face', () => {
  const candidates = font_candidates()
  const data_home = env('XDG_DATA_HOME') || `${env('HOME') ?? '/'}/.local/share`
  assert.ok(
    candidates.includes(`${data_home}/fonts/dominux/${FACE}`),
    'the session installs the face under $XDG_DATA_HOME/fonts/dominux',
  )
  assert.ok(
    candidates.some((path) => path.endsWith(`/contrib/bundle/fonts/${FACE}`)),
    'the staged bundle face is a fallback candidate',
  )
})

await test('the typeface loads the face, sizes it from the bar height, and keeps the draw contract', async () => {
  const bytes = await readFile(FONT_URL.pathname)
  const face = await create_typeface({ height: 61, read: async () => bytes })
  assert.ok(face !== null, 'a readable face yields a typeface')
  assert.equal(face.size, typeface_size(61, null))
  assert.equal(face.size, 33, '61 px bar height maps to the 13/24 base size')
  assert.ok(face.line_height > 0)
  assert.ok(face.width('M') > 0)
  const ink = face.ink('M')
  assert.ok(ink !== null && ink !== undefined && ink.width > 0 && ink.height > 0)

  const before = new Uint8Array(80 * 48 * 4)
  const frame = before.slice()
  const used = face.draw(frame, 80, 48, 'M', 3, 2, [255, 255, 255], 70)
  assert.ok(used > 0, 'draw returns the advance so the launcher can place the caret')
  assert.ok(count_changed(before, frame) > 0, 'draw paints glyph pixels through the frame, width, height signature')
})

await test('a missing font is null so callers can fall back to the bitmap face', async () => {
  const face = await create_typeface({ height: 24, read: async () => null })
  assert.equal(face, null)
  const broken = await create_typeface({ height: 24, read: async () => new Uint8Array(8) })
  assert.equal(broken, null)
})

const source_of = (size = 8) => ({
  line_height: 16,
  ascent: 16,
  fallback_advance: 7,
  width: (text) => Array.from(String(text)).length * size,
  ink: (character) => {
    const code = String(character).codePointAt(0)
    if (code === 0x20) return null
    const ink = { width: size, height: size, left: 0, top: size, advance: size, coverage: new Uint8Array(size * size) }
    ink.coverage.fill(code & 0xff)
    return ink
  },
})

await test('the atlas is a 2-D grid matching the shader, bumping version once per glyph', () => {
  assert.equal(atlas_dimensions.width, ATLAS_COLUMNS * ATLAS_CELL)
  assert.equal(atlas_dimensions.height, Math.floor(atlas_dimensions.bytes / atlas_dimensions.width))
  assert.ok(ATLAS_CELL >= 40, 'the cell fits a scaled bar glyph')
  const atlas = create_atlas(source_of(8))
  const first = atlas.glyph('A')
  assert.equal(first.cell, 0)
  assert.equal(atlas.version, 1)
  const repeated = atlas.glyph('A')
  assert.equal(repeated, first)
  assert.equal(atlas.version, 1, 'a cached glyph does not trigger another GPU upload')
  assert.equal(atlas.coverage[0], 'A'.codePointAt(0) & 0xff)
  for (let index = 1; index < 32; index++) atlas.glyph(String.fromCharCode(65 + index))
  const wrapped = atlas.glyph('a')
  assert.equal(wrapped.cell, 32)
  assert.equal(atlas.version, 33)
  const column = wrapped.cell % ATLAS_COLUMNS
  const row = Math.floor(wrapped.cell / ATLAS_COLUMNS)
  assert.equal(
    atlas.coverage[row * ATLAS_CELL * atlas.width + column * ATLAS_CELL],
    'a'.codePointAt(0) & 0xff,
    'a cell is stored where the shader computes it, not linearly',
  )
})

await test('the atlas keeps a 40 px ink and gives missing glyphs the fallback advance', () => {
  const atlas = create_atlas(source_of(40))
  const big = atlas.glyph('M')
  assert.equal(big.width, 40)
  assert.equal(big.height, 40)
  assert.equal(atlas.version, 1)
  const space = atlas.glyph(' ')
  assert.equal(space.width, 0)
  assert.equal(space.advance, 7)
  assert.equal(atlas.version, 1, 'a missing glyph does not mark the atlas dirty')
})

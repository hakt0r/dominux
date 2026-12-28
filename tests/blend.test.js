// blend — every PictOp resolves to the intended Vulkan fixed-function factors.

import { assert, test } from 'test:runner'
import {
  BLEND_DST_ALPHA,
  BLEND_ONE,
  BLEND_ONE_MINUS_DST_ALPHA,
  BLEND_ONE_MINUS_SRC_ALPHA,
  BLEND_SRC_ALPHA,
  BLEND_ZERO,
  BLENDS,
  COLOR_WRITE_ALL,
  FORMAT_B8G8R8A8_UNORM,
  FORMAT_R8_UNORM,
  MASK_ALPHA,
  mask_channel,
  MASK_RED,
} from '../src/backend/vk/consts.js'
import { ADVANCED_OPS, blend_error, DEST_READ_OPS, resolve_blend } from '../src/backend/vk/blends.js'

const ALL = COLOR_WRITE_ALL

const EXPECTED = {
  clear: [BLEND_ZERO, BLEND_ZERO, BLEND_ZERO, BLEND_ZERO, ALL],
  src: [BLEND_ONE, BLEND_ZERO, BLEND_ONE, BLEND_ZERO, ALL],
  dst: [BLEND_ZERO, BLEND_ONE, BLEND_ZERO, BLEND_ONE, ALL],
  over: [BLEND_ONE, BLEND_ONE_MINUS_SRC_ALPHA, BLEND_ONE, BLEND_ONE_MINUS_SRC_ALPHA, ALL],
  over_reverse: [BLEND_ONE_MINUS_DST_ALPHA, BLEND_ONE, BLEND_ONE_MINUS_DST_ALPHA, BLEND_ONE, ALL],
  in: [BLEND_DST_ALPHA, BLEND_ZERO, BLEND_DST_ALPHA, BLEND_ZERO, ALL],
  in_reverse: [BLEND_ZERO, BLEND_SRC_ALPHA, BLEND_ZERO, BLEND_SRC_ALPHA, ALL],
  out: [BLEND_ONE_MINUS_DST_ALPHA, BLEND_ZERO, BLEND_ONE_MINUS_DST_ALPHA, BLEND_ZERO, ALL],
  out_reverse: [BLEND_ZERO, BLEND_ONE_MINUS_SRC_ALPHA, BLEND_ZERO, BLEND_ONE_MINUS_SRC_ALPHA, ALL],
  atop: [BLEND_DST_ALPHA, BLEND_ONE_MINUS_SRC_ALPHA, BLEND_DST_ALPHA, BLEND_ONE_MINUS_SRC_ALPHA, ALL],
  atop_reverse: [BLEND_ONE_MINUS_DST_ALPHA, BLEND_SRC_ALPHA, BLEND_ONE_MINUS_DST_ALPHA, BLEND_SRC_ALPHA, ALL],
  xor: [
    BLEND_ONE_MINUS_DST_ALPHA,
    BLEND_ONE_MINUS_SRC_ALPHA,
    BLEND_ONE_MINUS_DST_ALPHA,
    BLEND_ONE_MINUS_SRC_ALPHA,
    ALL,
  ],
  add: [BLEND_ONE, BLEND_ONE, BLEND_ONE, BLEND_ONE, ALL],
}

const VARIANTS = Object.keys(EXPECTED)

const check = (name, factors) => {
  const entry = BLENDS[name]
  assert.ok(entry !== undefined, `${name} must be in the blend table`)
  assert.equal(entry.srcColor, factors[0], `${name} srcColor`)
  assert.equal(entry.dstColor, factors[1], `${name} dstColor`)
  assert.equal(entry.srcAlpha, factors[2], `${name} srcAlpha`)
  assert.equal(entry.dstAlpha, factors[3], `${name} dstAlpha`)
  assert.equal(entry.writeMask, factors[4], `${name} writeMask`)
}

for (const [name, factors] of Object.entries(EXPECTED)) {
  await test(`pict op ${name} selects its exact blend factors`, () => check(name, factors))
}

await test('the table has no op left on the over fallback', () => {
  const shipped = Object.keys(BLENDS).sort()
  const covered = Object.keys(EXPECTED).sort()
  assert.equal(shipped.join(','), covered.join(','), 'every exported blend is asserted above')
  for (const name of shipped) {
    const resolved = resolve_blend(name)
    assert.ok(resolved !== null, `${name} resolves`)
    assert.equal(resolved.entry, BLENDS[name], `${name} resolves to its own entry`)
  }
})

await test('saturate is a destination-read op, never over', () => {
  assert.ok(DEST_READ_OPS.includes('saturate'), 'saturate is classified as destination-read')
  assert.equal(resolve_blend('saturate'), null, 'saturate has no fixed-function entry')
  assert.ok(blend_error('saturate').includes('destination-read'), 'the error names the missing pass')
})

await test('advanced blend ops are rejected instead of drawing over', () => {
  for (const op of ADVANCED_OPS) {
    assert.equal(resolve_blend(op), null, `${op} has no fixed-function entry`)
    assert.ok(blend_error(op).includes('Porter-Duff'), `${op} reports why it cannot blend`)
  }
})

await test('disjoint and conjoint variants reduce to the plain op only when disjoint', () => {
  for (const base of VARIANTS) {
    for (const prefix of ['disjoint', 'conjoint']) {
      const op = `${prefix}_${base}`
      assert.equal(resolve_blend(op), null, `${op} needs disjoint geometry`)
      const resolved = resolve_blend(op, { disjoint: true })
      assert.ok(resolved !== null, `${op} resolves for known-disjoint geometry`)
      assert.equal(resolved.key, base, `${op} reuses the ${base} pipeline`)
      assert.equal(resolved.entry, BLENDS[base], `${op} uses the ${base} factors`)
    }
  }
})

await test('unknown pict ops fail loudly rather than falling back to over', () => {
  assert.equal(resolve_blend('multiply_hard'), null)
  assert.ok(blend_error('multiply_hard').includes('unknown'), 'unknown ops name themselves')
})

await test('clip masks swizzle by format: A8 red, BGRA alpha', () => {
  assert.equal(mask_channel(FORMAT_R8_UNORM), MASK_RED, 'A8 coverage lives in red')
  assert.equal(mask_channel(FORMAT_B8G8R8A8_UNORM), MASK_ALPHA, 'BGRA coverage lives in alpha')
  assert.equal(mask_channel(undefined), MASK_ALPHA, 'imported/unlabelled masks default to alpha')
})

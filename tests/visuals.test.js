// visuals — the setup table must describe each depth with a real X visual class.

import { test, assert } from 'test:runner'
import { create_state, depth_of_visual, ROOT_VISUAL } from '../src/server/state.js'

const visual_at = (screen, depth) => screen.depths.find((entry) => entry.depth === depth)?.visuals[0]

await test('the depth-1 visual is StaticGray with no channel masks', () => {
  const state = create_state({})
  const visual = visual_at(state.screen, 1)
  assert.equal(visual.class, 0, 'StaticGray')
  assert.equal(visual.bitsPerPixel, 1, 'one bit per pixel')
  assert.equal(visual.colormapEntries, 2, 'two colormap entries')
  assert.equal(visual.redMask, 0, 'no red mask')
  assert.equal(visual.greenMask, 0, 'no green mask')
  assert.equal(visual.blueMask, 0, 'no blue mask')
})

await test('depth-24 and depth-32 visuals are TrueColor RGB with 256 entries', () => {
  const state = create_state({})
  for (const depth of [24, 32]) {
    const visual = visual_at(state.screen, depth)
    assert.equal(visual.class, 4, `depth ${depth} TrueColor`)
    assert.equal(visual.bitsPerPixel, 32, `depth ${depth} 32bpp`)
    assert.equal(visual.colormapEntries, 256, `depth ${depth} entries`)
    assert.equal(visual.redMask, 0xff0000, `depth ${depth} red mask`)
    assert.equal(visual.greenMask, 0xff00, `depth ${depth} green mask`)
    assert.equal(visual.blueMask, 0xff, `depth ${depth} blue mask`)
  }
  assert.equal(depth_of_visual(state, ROOT_VISUAL), 24, 'root visual is 24-bit')
})

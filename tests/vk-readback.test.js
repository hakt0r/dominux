// vk-readback — a readback reuses one mapped staging buffer, so a full-screen
// GetImage does not create and map a fresh dmabuf every time.

import { assert, test } from 'test:runner'
import { vulkan } from './vk-parity-helpers.js'

if (vulkan === null) {
  test.skip('Vulkan readback staging reuse (no Vulkan device available)', () => {})
} else {
  await test('full and sub-rectangle readbacks reuse the staging buffer', async () => {
    const image = vulkan.image(6, 4)
    const bytes = new Uint8Array(6 * 4 * 4)
    for (let index = 0; index < 6 * 4; index++) {
      bytes[index * 4] = index
      bytes[index * 4 + 1] = index * 3
      bytes[index * 4 + 2] = 255 - index
      bytes[index * 4 + 3] = 0xff
    }
    vulkan.queue({ kind: 'upload', image, x: 0, y: 0, width: 6, height: 4, stride: 24, bytes })
    await vulkan.flush({ wait: true })
    const full = await vulkan.readback(image, { x: 0, y: 0, width: 6, height: 4 })
    assert.deepEqual([...full], [...bytes], 'the full readback returns the uploaded pixels')
    const staging = vulkan.readbackStaging
    assert.ok(staging != null && staging.size >= bytes.length, 'one staging buffer is kept')
    const sub = await vulkan.readback(image, { x: 1, y: 1, width: 3, height: 2 })
    assert.equal(vulkan.readbackStaging, staging, 'a smaller readback reuses the cached buffer')
    const expected = new Uint8Array(3 * 2 * 4)
    for (let row = 0; row < 2; row++) {
      const from = ((row + 1) * 6 + 1) * 4
      expected.set(bytes.subarray(from, from + 3 * 4), row * 3 * 4)
    }
    assert.deepEqual([...sub], [...expected], 'the sub-rectangle readback is correct')
    const again = await vulkan.readback(image, { x: 0, y: 0, width: 6, height: 4 })
    assert.deepEqual([...again], [...bytes], 'a second full readback still sees the pixels')
    assert.equal(vulkan.readbackStaging, staging, 'the staging buffer stays allocated')
  })
}

// vk-import-fd — Vulkan dma-buf import owns its descriptor, so the server
// hands it a duplicate and keeps the original for later reads and release.

import { test, assert } from 'test:runner'
import { load_shim } from '../src/backend/shim.js'
import { import_dmabuf } from '../src/backend/vkimage.js'

const DRM_XRGB8888 = 0x34325258
const the_null = () => null
const the_error = (error) => error
const bytes_of = (size, fill) => {
  const bytes = new Uint8Array(size)
  fill(new DataView(bytes.buffer))
  return bytes
}

const u64_bytes = (value) => bytes_of(8, (view) => view.setBigUint64(0, BigInt(value), true))
const requirements_bytes = () => bytes_of(24, (view) => {
  view.setBigUint64(0, 4096n, true)
  view.setBigUint64(8, 8n, true)
  view.setUint32(16, 1, true)
})
const fd_properties_bytes = () => bytes_of(24, (view) => view.setUint32(16, 1, true))

const fake_surface = (shim, { close_import = true, fail_properties = false, seen }) => ({
  instance: 1,
  device: 2,
  extensions: new Set(['VK_EXT_external_memory_dma_buf', 'VK_KHR_external_memory_fd']),
  memoryProperties: { types: [{ flags: 0, heapIndex: 0 }], heaps: [] },
  loader: {
    resolve: async (_instance, name) => {
      if (name === 'vkCreateImage') return async (_device, _info, _alloc, out) => {
        await shim.write_bytes(out, u64_bytes(0x111))
        return 0
      }
      if (name === 'vkDestroyImage') return async () => {}
      if (name === 'vkGetMemoryFdPropertiesKHR') return async (_device, _type, fd, properties) => {
        seen.fd_properties = fd
        if (fail_properties) return -1
        await shim.write_bytes(properties, fd_properties_bytes())
        return 0
      }
      if (name === 'vkGetImageMemoryRequirements') return async (_device, _image, out) => {
        await shim.write_bytes(out, requirements_bytes())
        return undefined
      }
      if (name === 'vkAllocateMemory') return async (_device, _allocate_info, _alloc, out) => {
        seen.import_fd = seen.fd_properties
        if (close_import) await shim.close(seen.fd_properties)
        await shim.write_bytes(out, u64_bytes(0x222))
        return 0
      }
      if (name === 'vkBindImageMemory') return async () => 0
      return async () => undefined
    },
  },
})

const shim = await load_shim().catch(the_null)

if (shim === null) {
  test.skip('Vulkan dma-buf import duplicates the source descriptor (shim unavailable)', () => {})
} else {
  await test('Vulkan dma-buf import receives a duplicate and leaves the source fd open', async () => {
    const source_fd = await shim.memfd_create('dominux-import-test', 4096)
    assert.ok(source_fd >= 0, 'test creates a source descriptor')
    const seen = {}
    const surface = fake_surface(shim, { close_import: true, seen })
    try {
      const imported = await import_dmabuf(surface, source_fd, 8, 8, 32, DRM_XRGB8888).catch(the_error)
      assert.equal(imported instanceof Error, false, 'import succeeds')
      assert.equal(seen.fd_properties, seen.import_fd, 'both Vulkan calls see the same duplicate')
      assert.ok(seen.import_fd >= 0 && seen.import_fd !== source_fd, 'the driver receives a duplicate, not the source fd')
      assert.ok(await shim.fd_size(seen.import_fd) < 0, 'the simulated driver closed the duplicate')
      assert.ok(await shim.fd_size(source_fd) >= 0, 'the server source descriptor stays open')
    } finally {
      await shim.close(source_fd)
    }
  })

  await test('a failed Vulkan import closes its duplicate and leaves the source fd open', async () => {
    const source_fd = await shim.memfd_create('dominux-import-test', 4096)
    assert.ok(source_fd >= 0, 'test creates a source descriptor')
    const seen = {}
    const surface = fake_surface(shim, { close_import: false, fail_properties: true, seen })
    try {
      const imported = await import_dmabuf(surface, source_fd, 8, 8, 32, DRM_XRGB8888).catch(the_error)
      assert.equal(imported instanceof Error, true, 'import reports the failure')
      assert.ok(seen.fd_properties >= 0 && seen.fd_properties !== source_fd, 'the driver was given a duplicate')
      assert.ok(await shim.fd_size(seen.fd_properties) < 0, 'the unused duplicate is closed')
      assert.ok(await shim.fd_size(source_fd) >= 0, 'the server source descriptor stays open')
    } finally {
      await shim.close(source_fd)
    }
  })
}

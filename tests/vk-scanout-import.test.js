// vk-scanout-import — physical device selection follows the KMS card, and
// dumb-buffer scanout targets check the imported stride before rendering.

import { assert, test } from 'test:runner'
import { load_shim } from '../src/backend/shim.js'
import { read_card_identity, select_device } from '../src/backend/vulkan.js'
import { create_scanout_targets } from '../src/backend/scanout-targets.js'
import { IMAGE_TILING_DRM_MODIFIER, SCANOUT_USAGE, USAGE_COLOR_ATTACHMENT } from '../src/backend/vkimage.js'
import * as V from '../src/backend/vkstructs.js'

const DMA_BUF = 'VK_EXT_external_memory_dma_buf'
const EXTERNAL_FD = 'VK_KHR_external_memory_fd'
const the_null = () => null

const device_of = (overrides = {}) => ({
  vendorID: 0x1002,
  deviceID: 0x744c,
  deviceName: 'AMD Radeon RX 7900 XT',
  queueFlags: 0x3,
  extensions: new Set([DMA_BUF, EXTERNAL_FD]),
  ...overrides,
})

const bytes_of = (size, fill) => {
  const bytes = new Uint8Array(size)
  fill(new DataView(bytes.buffer))
  return bytes
}

const u64_bytes = (value) => bytes_of(8, (view) => view.setBigUint64(0, BigInt(value), true))
const layout_bytes = (rowPitch) =>
  bytes_of(V.SUBRESOURCE_LAYOUT.size, (view) => {
    view.setBigUint64(V.SUBRESOURCE_LAYOUT.rowPitch, BigInt(rowPitch), true)
  })

await test('physical device selection picks the card matching vendor and device', () => {
  const devices = [
    device_of({ deviceID: 0x164e, deviceName: 'Radeon 780M' }),
    device_of({ vendorID: 0x1234, deviceID: 0x5678, deviceName: 'VKMS' }),
    device_of({ deviceName: 'Radeon RX 7900 XT' }),
  ]
  assert.equal(select_device(devices, { vendor: 0x1002, device: 0x744c }), 2, 'the RX 7900 XT is chosen')
  assert.equal(select_device(devices, { vendor: 0x1002, device: 0x164e }), 0, 'the iGPU is chosen for its ids')
  assert.equal(select_device(devices, null), 0, 'without a card the first capable device wins')
})

await test('physical device selection matches PCI functions and UUIDs', () => {
  const devices = [
    device_of({ pciBus: 4, pciDevice: 0, pciFunction: 0, deviceUUID: 'aaaa1111aaaa1111aaaa1111aaaa1111' }),
    device_of({ pciBus: 3, pciDevice: 0, pciFunction: 0, deviceUUID: 'bbbb2222bbbb2222bbbb2222bbbb2222' }),
  ]
  assert.equal(select_device(devices, { vendor: 0x1002, device: 0x744c, pciBus: 3, pciDevice: 0, pciFunction: 0 }), 1)
  assert.equal(
    select_device(devices, { deviceUUID: 'BBBB-2222-BBBB-2222-BBBB-2222-BBBB-2222' }),
    1,
    'UUIDs compare normalized',
  )
  const mismatch = select_device(devices, { vendor: 0x1002, device: 0x744c, pciBus: 7 })
  assert.equal(mismatch instanceof Error, true, 'a bus mismatch rejects devices that report a different bus')
  const partial = [device_of({ pciBus: 4 }), device_of({})]
  assert.equal(
    select_device(partial, { vendor: 0x1002, device: 0x744c, pciBus: 7 }),
    1,
    'missing PCI info falls back to ids',
  )
})

await test('physical device selection rejects devices without dma-buf extensions or queues', () => {
  const missing_dmabuf = select_device([device_of({ extensions: new Set([DMA_BUF]) })], null)
  assert.equal(missing_dmabuf instanceof Error, true, 'missing external memory fd is refused')
  assert.ok(missing_dmabuf.message.includes(EXTERNAL_FD), 'the error names the missing extension')
  const missing_all = select_device([device_of({ extensions: new Set() })], null)
  assert.equal(missing_all instanceof Error, true, 'a device without external memory support is refused')
  const no_graphics = select_device([device_of({ queueFlags: 0x2 })], null)
  assert.equal(no_graphics instanceof Error, true, 'a compute-only device is refused')
  const no_match = select_device([device_of({ deviceID: 0x9999 })], { vendor: 0x1002, device: 0x744c })
  assert.equal(no_match instanceof Error, true, 'no matching card is an error value')
  assert.ok(no_match.message.includes('0x1002'), 'the error names the card identity')
})

await test('card identity reads vendor, device and PCI slot from sysfs', async () => {
  const files = {
    '/sys/class/drm/card0/device/vendor': '0x1002\n',
    '/sys/class/drm/card0/device/device': '0x744c\n',
    '/sys/class/drm/card0/device/uevent': 'DRIVER=amdgpu\nPCI_SLOT_NAME=0000:03:00.0\n',
  }
  const read = async (path) => {
    if (files[path] === undefined) throw new Error(`missing ${path}`)
    return files[path]
  }
  const identity = await read_card_identity('/dev/dri/card0', { read })
  assert.equal(identity.path, '/dev/dri/card0')
  assert.equal(identity.vendor, 0x1002)
  assert.equal(identity.device, 0x744c)
  assert.equal(identity.pciBus, 3)
  assert.equal(identity.pciDevice, 0)
  assert.equal(identity.pciFunction, 0)
  const explicit = await read_card_identity({
    vendor: 0x1002,
    device: 0x744c,
    pciBus: 5,
    pciDevice: 1,
    pciFunction: 2,
  }, {
    read: () => {
      throw new Error('should not read')
    },
  })
  assert.equal(explicit.pciBus, 5)
  assert.equal(explicit.device, 0x744c)
})

const fake_surface = (shim, calls, rowPitch) => ({
  instance: 1,
  device: 2,
  extensions: new Set([DMA_BUF, EXTERNAL_FD, 'VK_EXT_image_drm_format_modifier']),
  memoryProperties: { types: [{ flags: 0, heapIndex: 0 }], heaps: [] },
  loader: {
    resolve: async (_instance, name) => {
      if (name === 'vkCreateImage') {
        return async (_device, _info, _alloc, out) => {
          await shim.write_bytes(out, u64_bytes(0x111))
          return 0
        }
      }
      if (name === 'vkDestroyImage') {
        return async (_device, image) => {
          calls.destroyed = image
        }
      }
      if (name === 'vkGetImageSubresourceLayout') {
        return async (_device, _image, _subresource, out) => {
          calls.layoutQueried = true
          await shim.write_bytes(out, layout_bytes(rowPitch))
          return undefined
        }
      }
      if (name === 'vkGetMemoryFdPropertiesKHR') {
        return async (_device, _type, _fd, out) => {
          await shim.write_bytes(out, bytes_of(V.MEMORY_FD_PROPERTIES.size, (view) => {
            view.setUint32(V.MEMORY_FD_PROPERTIES.bits, 1, true)
          }))
          return 0
        }
      }
      if (name === 'vkGetImageMemoryRequirements') {
        return async (_device, _image, out) => {
          await shim.write_bytes(out, bytes_of(V.MEMORY_REQUIREMENTS.size, (view) => {
            view.setBigUint64(V.MEMORY_REQUIREMENTS.bytes, 4096n, true)
            view.setBigUint64(V.MEMORY_REQUIREMENTS.alignment, 8n, true)
            view.setUint32(V.MEMORY_REQUIREMENTS.bits, 1, true)
          }))
          return undefined
        }
      }
      if (name === 'vkAllocateMemory') {
        return async (_device, _info, _alloc, out) => {
          await shim.write_bytes(out, u64_bytes(0x222))
          return 0
        }
      }
      if (name === 'vkBindImageMemory') return async () => 0
      return async () => undefined
    },
  },
})

const scanout_ops = (shim, calls, overrides = {}) => ({
  create_dumb: async () => ({ handle: 0x55, pitch: 7680, size: 7680 * 1080, mapPtr: null }),
  add_fb2: async (_fd, dumb, width, height, format, modifier) => {
    calls.fbs.push({ pitch: dumb.pitch, width, height, format, modifier })
    return calls.fbs.length + 100
  },
  gem_close: async (_fd, handle) => {
    calls.closedHandles.push(handle)
    return null
  },
  rm_fb: async (_fd, fbId) => {
    calls.removedFbs.push(fbId)
    return null
  },
  prime_fd_to_handle: async () => {
    calls.primeToHandle = (calls.primeToHandle ?? 0) + 1
    return 0x66
  },
  load_shim: async () => shim,
  ...overrides,
})

const shim = await load_shim().catch(the_null)

if (shim === null) {
  test.skip('scanout imports request COLOR_ATTACHMENT and verify the stride (shim unavailable)', () => {})
} else {
  await test('scanout targets import with COLOR_ATTACHMENT usage and the explicit stride', async () => {
    const calls = { fbs: [], closedHandles: [], removedFbs: [] }
    const prime = await shim.memfd_create('dominux-scanout-prime', 4096)
    assert.ok(prime >= 0, 'test creates a prime descriptor')
    const seen = {}
    const ops = scanout_ops(shim, calls, {
      prime_handle_to_fd: async () => prime,
      import_dmabuf: async (_vulkan, _fd, width, height, stride, format, modifier, offset, options) => {
        seen.import = { width, height, stride, format, modifier, offset, options }
        return { handle: 0x111n, width, height, stride, format: 44, scanout: true, context: {} }
      },
    })
    const result = await create_scanout_targets({ fd: 7 }, {}, 1920, 1080, 1, ops)
    assert.equal(result instanceof Error, false, 'targets are created')
    assert.equal(seen.import.options.usage & USAGE_COLOR_ATTACHMENT, USAGE_COLOR_ATTACHMENT)
    assert.equal(seen.import.options.usage, SCANOUT_USAGE, 'scanout usage is passed')
    assert.equal(seen.import.options.tiling, IMAGE_TILING_DRM_MODIFIER, 'explicit linear tiling is requested')
    assert.equal(seen.import.options.checkStride, true, 'the stride is verified')
    assert.equal(seen.import.stride, 7680, 'the dumb pitch is the import stride')
    assert.equal(result.images.length, 1)
    assert.equal(result.images[0].dumb.handle, 0x55)
    assert.ok(await shim.fd_size(prime) < 0, 'the prime fd is closed after import')
  })

  await test('a pitch mismatch falls back to create_scanout_image', async () => {
    const calls = { fbs: [], closedHandles: [], removedFbs: [], fallbacks: [] }
    const prime = await shim.memfd_create('dominux-scanout-mismatch', 4096)
    assert.ok(prime >= 0, 'test creates a prime descriptor')
    const surface = fake_surface(shim, calls, 7712)
    const ops = scanout_ops(shim, calls, {
      prime_handle_to_fd: async () => prime,
      create_scanout_image: async (_vulkan, width, height, format) => {
        calls.fallbacks.push({ width, height, format })
        return { handle: 0x333n, fd: -1, width, height, stride: width * 4, format: 44, scanout: true }
      },
    })
    const result = await create_scanout_targets({ fd: 7 }, surface, 1920, 1080, 1, ops)
    assert.equal(result instanceof Error, false, 'the fallback keeps the target available')
    assert.equal(calls.layoutQueried, true, 'the imported rowPitch was checked')
    assert.equal(calls.destroyed, 0x111n, 'the mismatched image is destroyed')
    assert.equal(calls.fallbacks.length, 1, 'create_scanout_image replaces the mismatched import')
    assert.equal(result.images[0].fallback, true, 'the returned image is the fallback')
    assert.equal(result.images[0].gemHandle, 0x66, 'the fallback dmabuf is imported to KMS')
    assert.equal(result.images[0].stride, 7680)
    assert.equal(calls.fbs.length, 2, 'dumb framebuffer then fallback framebuffer')
    assert.equal(calls.fbs[0].pitch, 7680)
    assert.equal(calls.fbs[1].pitch, 7680)
    assert.ok(calls.removedFbs.includes(101), 'the dumb framebuffer is removed')
    assert.ok(calls.closedHandles.includes(0x55), 'the dumb GEM handle is released')
    assert.ok(await shim.fd_size(prime) < 0, 'the prime fd is closed')
  })

  await test('a failed fallback reports the error after releasing the dumb buffer', async () => {
    const calls = { fbs: [], closedHandles: [], removedFbs: [], fallbacks: [] }
    const prime = await shim.memfd_create('dominux-scanout-failed-fallback', 4096)
    assert.ok(prime >= 0, 'test creates a prime descriptor')
    const surface = fake_surface(shim, calls, 7712)
    const ops = scanout_ops(shim, calls, {
      prime_handle_to_fd: async () => prime,
      create_scanout_image: async () => {
        calls.fallbacks.push(true)
        return new Error('dominux: no scanout image')
      },
    })
    const result = await create_scanout_targets({ fd: 7 }, surface, 1920, 1080, 1, ops)
    assert.equal(result instanceof Error, true, 'target creation reports the fallback failure')
    assert.equal(calls.fallbacks.length, 1)
    assert.ok(calls.removedFbs.includes(101))
    assert.ok(calls.closedHandles.includes(0x55))
    assert.ok(await shim.fd_size(prime) < 0, 'the prime fd is closed')
  })
}

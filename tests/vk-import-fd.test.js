// vk-import-fd — Vulkan dma-buf import owns its descriptor, so the server
// hands it a duplicate and keeps the original for later reads and release.

import { assert, test } from 'test:runner'
import { pointer, pointerHandle } from 'rt:ffi'
import { readDir } from 'rt:io'
import { load_shim } from '../src/backend/shim.js'
import {
  IMAGE_TILING_DRM_MODIFIER,
  import_dmabuf,
  IMPORT_USAGE,
  SCANOUT_USAGE,
  USAGE_COLOR_ATTACHMENT,
} from '../src/backend/vkimage.js'
import * as V from '../src/backend/vkstructs.js'

const DRM_XRGB8888 = 0x34325258
const the_null = () => null
const the_error = (error) => error
const as_empty = () => []

const bytes_of = (size, fill) => {
  const bytes = new Uint8Array(size)
  fill(new DataView(bytes.buffer))
  return bytes
}

const view_of = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const u64_bytes = (value) => bytes_of(8, (view) => view.setBigUint64(0, BigInt(value), true))
const requirements_bytes = () =>
  bytes_of(V.MEMORY_REQUIREMENTS.size, (view) => {
    view.setBigUint64(V.MEMORY_REQUIREMENTS.bytes, 4096n, true)
    view.setBigUint64(V.MEMORY_REQUIREMENTS.alignment, 8n, true)
    view.setUint32(V.MEMORY_REQUIREMENTS.bits, 1, true)
  })
const fd_properties_bytes = () =>
  bytes_of(V.MEMORY_FD_PROPERTIES.size, (view) => view.setUint32(V.MEMORY_FD_PROPERTIES.bits, 1, true))
const layout_bytes = (rowPitch) =>
  bytes_of(V.SUBRESOURCE_LAYOUT.size, (view) => {
    view.setBigUint64(V.SUBRESOURCE_LAYOUT.rowPitch, BigInt(rowPitch), true)
  })

const read_chain = async (shim, info, pokes) => {
  const infoView = view_of(await shim.read_bytes(info, V.IMAGE_CREATE.size))
  const result = {
    tiling: infoView.getUint32(V.IMAGE_CREATE.tiling, true),
    usage: infoView.getUint32(V.IMAGE_CREATE.usage, true),
  }
  const external = chained(pokes, info, V.IMAGE_CREATE.pNext)
  if (external === null) return result
  const externalPtr = pointer(external)
  const externalView = view_of(await shim.read_bytes(externalPtr, V.EXTERNAL_MEMORY_IMAGE_CREATE.size))
  result.handleTypes = externalView.getUint32(V.EXTERNAL_MEMORY_IMAGE_CREATE.handleTypes, true)
  const modifier = chained(pokes, externalPtr, V.EXTERNAL_MEMORY_IMAGE_CREATE.pNext)
  if (modifier === null) return result
  const modifierPtr = pointer(modifier)
  const modifierView = view_of(await shim.read_bytes(modifierPtr, V.DRM_MODIFIER_EXPLICIT.size))
  result.modifier = modifierView.getBigUint64(V.DRM_MODIFIER_EXPLICIT.modifier, true)
  result.planeCount = modifierView.getUint32(V.DRM_MODIFIER_EXPLICIT.planeCount, true)
  const layouts = chained(pokes, modifierPtr, V.DRM_MODIFIER_EXPLICIT.layouts)
  const layoutView = view_of(await shim.read_bytes(pointer(layouts), V.SUBRESOURCE_LAYOUT.size))
  result.rowPitch = layoutView.getBigUint64(V.SUBRESOURCE_LAYOUT.rowPitch, true)
  result.bytes = layoutView.getBigUint64(V.SUBRESOURCE_LAYOUT.bytes, true)
  return result
}

const chained = (pokes, base, offset) => {
  for (let index = pokes.length - 1; index >= 0; index--) {
    if (pokes[index].base === pointerHandle(base) && pokes[index].offset === offset) return pokes[index].target
  }
  return null
}

const fake_surface = (shim, options = {}) => {
  const seen = options.seen ?? {}
  const pokes = options.pokes ?? recorded_pokes
  return {
    instance: 1,
    device: 2,
    extensions: new Set(
      options.extensions ?? [
        'VK_EXT_external_memory_dma_buf',
        'VK_KHR_external_memory_fd',
        'VK_EXT_image_drm_format_modifier',
      ],
    ),
    memoryProperties: { types: [{ flags: 0, heapIndex: 0 }], heaps: [] },
    loader: {
      resolve: async (_instance, name) => {
        if (name === 'vkCreateImage') {
          return async (_device, info, _alloc, out) => {
            seen.image = await read_chain(shim, info, pokes)
            await shim.write_bytes(out, u64_bytes(options.image_handle ?? 0x111))
            return 0
          }
        }
        if (name === 'vkDestroyImage') {
          return async (_device, image) => {
            seen.destroyed = image
          }
        }
        if (name === 'vkGetImageSubresourceLayout') {
          if (options.missing_layout === true) return null
          return async (_device, _image, _subresource, out) => {
            seen.layout_queried = true
            await shim.write_bytes(out, layout_bytes(options.row_pitch ?? options.stride ?? 32))
            return undefined
          }
        }
        if (name === 'vkGetMemoryFdPropertiesKHR') {
          return async (_device, _type, fd, properties) => {
            seen.fd_properties = fd
            if (options.fail_properties === true) return -1
            await shim.write_bytes(properties, fd_properties_bytes())
            return 0
          }
        }
        if (name === 'vkGetImageMemoryRequirements') {
          return async (_device, _image, out) => {
            await shim.write_bytes(out, requirements_bytes())
            return undefined
          }
        }
        if (name === 'vkAllocateMemory') {
          return async (_device, _allocate_info, _alloc, out) => {
            seen.import_fd = seen.fd_properties
            if (options.close_import === true) await shim.close(seen.fd_properties)
            if (options.fail_allocate === true) return -2
            await shim.write_bytes(out, u64_bytes(0x222))
            return 0
          }
        }
        if (name === 'vkBindImageMemory') {
          return async (_device, _image, memory) => {
            seen.bound_memory = memory
            return options.fail_bind === true ? -1 : 0
          }
        }
        if (name === 'vkFreeMemory') {
          return async (_device, memory) => {
            seen.freed = memory
          }
        }
        return async () => undefined
      },
    },
  }
}

const fd_count = async () => {
  const entries = await Promise.resolve().then(() => readDir('/proc/self/fd')).catch(as_empty)
  return entries.length
}

const shim = await load_shim().catch(the_null)
const recorded_pokes = []

if (shim !== null) {
  const original_poke = shim.poke_ptr
  shim.poke_ptr = async (base, offset, value) => {
    recorded_pokes.push({ base: pointerHandle(base), offset, target: pointerHandle(value) })
    return original_poke(base, offset, value)
  }
}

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
      assert.equal(imported.usage, IMPORT_USAGE, 'default import usage is unchanged')
      assert.equal(seen.image.usage, IMPORT_USAGE, 'the texture usage omits COLOR_ATTACHMENT')
      assert.equal(seen.image.tiling, 1, 'plain linear tiling for a non-explicit import')
      assert.equal(seen.fd_properties, seen.import_fd, 'both Vulkan calls see the same duplicate')
      assert.ok(
        seen.import_fd >= 0 && seen.import_fd !== source_fd,
        'the driver receives a duplicate, not the source fd',
      )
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
      assert.equal(seen.destroyed, 0x111n, 'the created image is destroyed on failure')
      assert.ok(seen.fd_properties >= 0 && seen.fd_properties !== source_fd, 'the driver was given a duplicate')
      assert.ok(await shim.fd_size(seen.fd_properties) < 0, 'the unused duplicate is closed')
      assert.ok(await shim.fd_size(source_fd) >= 0, 'the server source descriptor stays open')
    } finally {
      await shim.close(source_fd)
    }
  })

  await test('a scanout import requests COLOR_ATTACHMENT usage and an explicit linear layout', async () => {
    const source_fd = await shim.memfd_create('dominux-import-scanout', 4096)
    assert.ok(source_fd >= 0, 'test creates a source descriptor')
    const seen = {}
    const surface = fake_surface(shim, { close_import: true, seen })
    try {
      const imported = await import_dmabuf(surface, source_fd, 1920, 1080, 7680, DRM_XRGB8888, 0n, 0n, {
        usage: SCANOUT_USAGE,
        tiling: IMAGE_TILING_DRM_MODIFIER,
      }).catch(the_error)
      assert.equal(imported instanceof Error, false, 'scanout import succeeds')
      assert.equal(imported.usage, SCANOUT_USAGE, 'the returned image records scanout usage')
      assert.equal(imported.usage & USAGE_COLOR_ATTACHMENT, USAGE_COLOR_ATTACHMENT, 'render target usage is declared')
      assert.equal(seen.image.usage, SCANOUT_USAGE, 'vkCreateImage receives COLOR_ATTACHMENT')
      assert.equal(seen.image.tiling, IMAGE_TILING_DRM_MODIFIER, 'explicit modifier tiling is requested')
      assert.equal(seen.image.handleTypes, 0x200, 'the image is dma-buf external')
      assert.equal(seen.image.modifier, 0n, 'DRM_FORMAT_MOD_LINEAR is zero')
      assert.equal(seen.image.planeCount, 1, 'one plane layout')
      assert.equal(seen.image.rowPitch, 7680n, 'the explicit layout carries the dumb pitch')
      assert.equal(seen.image.bytes, BigInt(7680 * 1080), 'the plane spans the full dumb buffer')
    } finally {
      await shim.close(source_fd)
    }
  })

  await test('a dmabuf whose driver reports no rowPitch keeps the requested layout', async () => {
  const source_fd = await shim.memfd_create('dominux-import-zero-pitch', 4096)
  assert.ok(source_fd >= 0, 'test creates a source descriptor')
  const seen = {}
  const surface = fake_surface(shim, { close_import: true, seen, row_pitch: 0 })
  try {
    const imported = await import_dmabuf(surface, source_fd, 1920, 1080, 7680, DRM_XRGB8888, 0n, 0n, {
      usage: SCANOUT_USAGE,
      tiling: IMAGE_TILING_DRM_MODIFIER,
      checkStride: true,
    }).catch(the_error)
    assert.equal(imported instanceof Error, false, 'a driver that reports no pitch is trusted for the explicit layout')
    assert.equal(seen.layout_queried, true, 'vkGetImageSubresourceLayout was still queried')
  } finally {
    await shim.close(source_fd)
  }
})

await test('a dmabuf whose rowPitch differs from the stride is rejected and destroyed', async () => {
    const source_fd = await shim.memfd_create('dominux-import-pitch', 4096)
    assert.ok(source_fd >= 0, 'test creates a source descriptor')
    const seen = {}
    const surface = fake_surface(shim, { close_import: false, seen, row_pitch: 7712 })
    try {
      const before = await fd_count()
      const imported = await import_dmabuf(surface, source_fd, 1920, 1080, 7680, DRM_XRGB8888, 0n, 0n, {
        usage: SCANOUT_USAGE,
        tiling: IMAGE_TILING_DRM_MODIFIER,
        checkStride: true,
      }).catch(the_error)
      const after = await fd_count()
      assert.equal(imported instanceof Error, true, 'the pitch mismatch is an error value')
      assert.ok(imported.message.includes('rowPitch'), 'the error names the pitch mismatch')
      assert.equal(seen.layout_queried, true, 'vkGetImageSubresourceLayout was queried')
      assert.equal(seen.destroyed, 0x111n, 'the mismatched image is destroyed')
      assert.equal(after, before, 'the duplicated descriptor was closed')
      assert.ok(await shim.fd_size(source_fd) >= 0, 'the source descriptor stays open')
    } finally {
      await shim.close(source_fd)
    }
  })

  await test('a missing rowPitch query rejects the import and destroys the image', async () => {
    const source_fd = await shim.memfd_create('dominux-import-nolayout', 4096)
    assert.ok(source_fd >= 0, 'test creates a source descriptor')
    const seen = {}
    const surface = fake_surface(shim, { close_import: false, seen, missing_layout: true })
    try {
      const imported = await import_dmabuf(surface, source_fd, 1920, 1080, 7680, DRM_XRGB8888, 0n, 0n, {
        usage: SCANOUT_USAGE,
        tiling: IMAGE_TILING_DRM_MODIFIER,
        checkStride: true,
      }).catch(the_error)
      assert.equal(imported instanceof Error, true, 'a missing layout entry rejects the import')
      assert.equal(seen.destroyed, 0x111n, 'the image is destroyed when the layout cannot be queried')
    } finally {
      await shim.close(source_fd)
    }
  })

  await test('a failed vkBindImageMemory frees the image and memory and closes the duplicate', async () => {
    const source_fd = await shim.memfd_create('dominux-import-bind', 4096)
    assert.ok(source_fd >= 0, 'test creates a source descriptor')
    const seen = {}
    const surface = fake_surface(shim, { close_import: false, fail_bind: true, seen })
    try {
      const imported = await import_dmabuf(surface, source_fd, 8, 8, 32, DRM_XRGB8888).catch(the_error)
      assert.equal(imported instanceof Error, true, 'the bind failure is an error value')
      assert.equal(seen.destroyed, 0x111n, 'the image is destroyed')
      assert.equal(seen.freed, 0x222n, 'the imported memory is freed')
      assert.ok(seen.fd_properties >= 0 && seen.fd_properties !== source_fd, 'the driver received a duplicate')
      assert.ok(await shim.fd_size(seen.fd_properties) < 0, 'the duplicate is closed after bind failure')
      assert.ok(await shim.fd_size(source_fd) >= 0, 'the source descriptor stays open')
    } finally {
      await shim.close(source_fd)
    }
  })

  await test('a failed vkAllocateMemory destroys the image and closes the duplicate', async () => {
    const source_fd = await shim.memfd_create('dominux-import-alloc', 4096)
    assert.ok(source_fd >= 0, 'test creates a source descriptor')
    const seen = {}
    const surface = fake_surface(shim, { close_import: false, fail_allocate: true, seen })
    try {
      const imported = await import_dmabuf(surface, source_fd, 8, 8, 32, DRM_XRGB8888).catch(the_error)
      assert.equal(imported instanceof Error, true, 'the allocation failure is an error value')
      assert.equal(seen.destroyed, 0x111n, 'the image is destroyed')
      assert.ok(await shim.fd_size(seen.fd_properties) < 0, 'the duplicate is closed after allocation failure')
      assert.ok(await shim.fd_size(source_fd) >= 0, 'the source descriptor stays open')
    } finally {
      await shim.close(source_fd)
    }
  })
}

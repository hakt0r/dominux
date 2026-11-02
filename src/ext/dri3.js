// DRI3 1.4 — the render node handle, dma-buf pixmaps and their fences.

import { DRI3 } from 'rt:x11/server/protocol/dri3.js'
import { ERROR } from 'rt:x11/server/protocol/opcodes.js'
import { import_pixmap } from 'rt:x11/server/pictures.js'
import { client_owns } from 'rt:x11/server/resources.js'
import { load_shim, is_null } from '../backend/shim.js'
import { with_pin } from '../backend/pixmap.js'
import { read_fence_value } from '../server/present-fence.js'

const SERVER_MAJOR = 1
const SERVER_MINOR = 4
const PAGE = 4096
const PROT_READ = 1
const PROT_WRITE = 2
const MAP_SHARED = 1
const O_RDONLY = 0
const O_CLOEXEC = 0x80000
const POLLIN = 1
const DRM_XRGB8888 = 0x34325258
const DRM_ARGB8888 = 0x34325241
const FENCE_SET = Uint8Array.of(1, 0, 0, 0)
const PLANE_SLOTS = 4
const RENDER_NODES = ['/dev/dri/renderD128', '/dev/dri/renderD129', '/dev/dri/renderD130', '/dev/dri/renderD131']
const the_null = () => null
const the_error = (error) => error
const the_minus_one = () => -1

export const extension = {
  name: 'DRI3',
  handle(ctx) {
    const r = ctx.req.r
    switch (ctx.req.data) {
      case DRI3.QueryVersion: return query_version(ctx, r)
      case DRI3.Open: return open(ctx)
      case DRI3.PixmapFromBuffer: return pixmap_from_buffer(ctx, r)
      case DRI3.BufferFromPixmap: return buffer_from_pixmap(ctx, r)
      case DRI3.FenceFromFD: return fence_from_fd(ctx, r)
      case DRI3.FDFromFence: return fd_from_fence(ctx, r)
      case DRI3.GetSupportedModifiers: return supported_modifiers(ctx, r)
      case DRI3.PixmapFromBuffers: return pixmap_from_buffers(ctx, r)
      case DRI3.BuffersFromPixmap: return buffers_from_pixmap(ctx, r)
      case DRI3.SetDRMDeviceInUse: return set_drm_device(ctx, r)
      default: return ctx.bad()
    }
  },
}

const shim_of = (state) => state.dri3Shim ?? (state.dri3Shim = Promise.resolve().then(load_shim))

const shim_or_null = (state) => shim_of(state).catch(the_null)

const defer = (task) => Promise.resolve().then(task).catch(the_error)

const with_shim = (state, task) =>
  defer(async () => {
    const shim = await shim_or_null(state)
    return shim === null ? null : task(shim)
  })

const query_version = (ctx, r) => {
  const client_major = r.u32()
  const client_minor = r.u32()
  const minor = client_major === SERVER_MAJOR ? Math.min(client_minor, SERVER_MINOR) : SERVER_MINOR
  return ctx.reply(0, (w) => { w.u32(SERVER_MAJOR); w.u32(minor) })
}

const open_render_node = async (state) => {
  const shim = await shim_or_null(state)
  if (shim === null) return -1
  const preferred = state.config?.renderNode
  const paths = preferred === undefined ? RENDER_NODES : [preferred, ...RENDER_NODES]
  for (const path of paths) {
    const fd = await shim.open_card(path).catch(the_minus_one)
    if (fd >= 0) return fd
  }
  return -1
}

const open = (ctx) => {
  defer(async () => {
    const fd = await open_render_node(ctx.state)
    if (fd < 0) return ctx.client.out.push(ctx.error(ERROR.Implementation, 0))
    return ctx.reply_fd(1, fd, () => {})
  })
  return null
}

const close_fds = (state, fds) => {
  if (fds.length === 0) return
  with_shim(state, async (shim) => {
    for (const fd of fds) await shim.close(fd).catch(the_error)
    return null
  })
}

// One recvmsg can carry the fds of several requests, and the connection hands
// the whole batch to the first fd-bearing request. Return the surplus to the
// client queue so the requests that follow still receive their descriptors.
const claim_fds = (ctx, count) => {
  const fds = ctx.req.fds ?? []
  const mine = fds.slice(0, count)
  if (fds.length > count) ctx.client.fds.unshift(...fds.slice(count))
  return mine
}

const adopt = (state, record) => {
  record.read = () => read_pixmap(state, record)
  record.release = () => release_pixmap(state, record)
  return record
}

const fd_matches = async (shim, fd, expected) => {
  if (!(fd >= 0)) return false
  const size = await shim.fd_size(fd).catch(the_minus_one)
  return size > 0 && (expected === undefined || size === expected)
}

// The close is deferred until the shim is ready, so the descriptor number may
// already belong to a freshly accepted client socket. Clearing it here and
// checking its size before closing keeps that socket out of reach.
const release_pixmap = (state, record) => {
  const fd = record.fd
  const expected = record.fdSize
  record.fd = -1
  record.released = true
  const finish = () => {
    if (record.gpu !== undefined && record.gpu !== null && state.dri3Vk !== undefined && state.dri3Vk !== null) {
      Promise.resolve(state.dri3Vk.renderer.free_image(record.gpu)).catch(the_error)
      record.gpu = null
    }
    with_shim(state, async (shim) => {
      if (record.dma !== undefined) await shim.munmap(record.dma.pointer, record.dma.span).catch(the_error)
      record.dma = undefined
      if (await fd_matches(shim, fd, expected)) await shim.close(fd).catch(the_error)
      return null
    })
  }
  if ((record.pins ?? 0) > 0) {
    record.releaseWhenFree = finish
    return
  }
  finish()
}

const poll_ready = async (shim, fd) => {
  const block = await shim.alloc(8).catch(the_null)
  if (block === null) return null
  const bytes = new Uint8Array(8)
  const view = new DataView(bytes.buffer)
  view.setInt32(0, fd, true)
  view.setInt16(4, POLLIN, true)
  await shim.write_bytes(block, bytes).catch(the_error)
  await shim.poll(block, 1, 8).catch(the_error)
  await shim.free(block).catch(the_error)
  return null
}

const map_pixmap = async (shim, fd, length) => {
  await poll_ready(shim, fd)
  const direct = await shim.mmap(length, PROT_READ, MAP_SHARED, fd, 0).catch(the_null)
  return direct === null ? null : { pointer: direct, span: length }
}

// radv exports swapchain images with AMDGPU_GEM_CREATE_NO_CPU_ACCESS, so the
// descriptor refuses every mmap. The bytes are only reachable through a GPU
// copy, using the server's own Vulkan device next to the software compositor.
const gpu_context = async (state) => {
  if (state.dri3Vk !== undefined) return state.dri3Vk
  state.dri3Vk = null
  const vulkan = await import('../backend/vulkan.js').catch(the_null)
  const renderers = await import('../backend/vk/renderer.js').catch(the_null)
  if (vulkan === null || renderers === null) return null
  const ctx = await vulkan.create_vulkan({}).catch(the_null)
  if (ctx === null) return null
  const renderer = await renderers.create_renderer(ctx).catch(the_null)
  if (renderer === null) {
    await ctx.destroy().catch(the_error)
    return null
  }
  state.dri3Vk = { module: vulkan, vulkan: ctx, renderer }
  return state.dri3Vk
}

const read_gpu = async (state, record, fd) => {
  const context = await gpu_context(state)
  if (context === null) return null
  if (record.gpu === undefined) {
    const stride = record.stride > 0 ? record.stride : record.width * 4
    const format = (record.depth ?? 24) === 32 ? DRM_ARGB8888 : DRM_XRGB8888
    const image = await context.module.import_dmabuf(context.vulkan, fd, record.width, record.height, stride, format).catch(the_error)
    record.gpu = image instanceof Error ? null : image
  }
  if (record.gpu === null) return null
  const area = { x: 0, y: 0, width: record.width, height: record.height }
  const bytes = await Promise.resolve(context.renderer.readback(record.gpu, area)).catch(the_error)
  if (bytes instanceof Error || bytes === null || bytes === undefined) return null
  return { bytes, stride: record.width * 4 }
}

const read_pixmap_body = async (state, record) => {
  const fd = record.fd
  if (!(fd >= 0)) return null
  const shim = await shim_or_null(state)
  if (shim === null) return null
  const stride = record.stride > 0 ? record.stride : record.width * 4
  const offset = record.offsets?.[0] ?? 0
  const length = stride * record.height
  if (!(length > 0)) return null
  if (record.dma === undefined) record.dma = await map_pixmap(shim, fd, offset + length)
  if (record.dma !== null && record.dma !== undefined) {
    const at = await shim.ptr_offset(record.dma.pointer, offset)
    const bytes = is_null(at) ? null : await shim.read_bytes(at, length).catch(the_error)
    if (bytes !== null && !(bytes instanceof Error)) return { bytes, stride }
  }
  return read_gpu(state, record, fd)
}

const read_pixmap = (state, record) => with_pin(record, () => read_pixmap_body(state, record))

const check = (ctx, spec) => {
  if (!client_owns(ctx.client, spec.pixmap) || ctx.state.resources.has(spec.pixmap)) {
    return ctx.error(ERROR.IDChoice, spec.pixmap)
  }
  if (ctx.res(spec.drawable, 'drawable') === null) return ctx.error(ERROR.Drawable, spec.drawable)
  if (!(spec.width > 0) || !(spec.height > 0)) return ctx.error(ERROR.Value, spec.pixmap)
  if (spec.depth !== 24 && spec.depth !== 32) return ctx.error(ERROR.Match, 0)
  if (spec.bpp !== 32) return ctx.error(ERROR.Match, 0)
  if (!(spec.fd >= 0)) return ctx.error(ERROR.Implementation, 0)
  if (spec.stride < spec.width * 4) return ctx.error(ERROR.Alloc, spec.stride)
  if (spec.size !== undefined && spec.size > 0 && spec.size < spec.stride * spec.height) {
    return ctx.error(ERROR.Alloc, spec.size)
  }
  return null
}

const import_buffer = (ctx, spec, fds) => {
  const failure = check(ctx, spec)
  if (failure !== null) {
    close_fds(ctx.state, fds)
    return failure
  }
  const record = import_pixmap(ctx.state, ctx.client, spec.pixmap, spec)
  const stride = spec.stride > 0 ? spec.stride : spec.width * 4
  record.fdSize = spec.size > 0 ? spec.size : stride * spec.height
  adopt(ctx.state, record)
  close_fds(ctx.state, fds.slice(1))
  return null
}

const pixmap_from_buffer = (ctx, r) => {
  const pixmap = r.u32()
  const drawable = r.u32()
  const size = r.u32()
  const width = r.u16()
  const height = r.u16()
  const stride = r.u16()
  const depth = r.u8()
  const bpp = r.u8()
  const fds = claim_fds(ctx, 1)
  return import_buffer(ctx, {
    pixmap, drawable, size, width, height, stride, depth, bpp,
    strides: [stride], offsets: [0], fd: fds[0] ?? -1,
  }, fds)
}

const pixmap_from_buffers = (ctx, r) => {
  const pixmap = r.u32()
  const drawable = r.u32()
  const count = r.u8()
  r.pad(3)
  const width = r.u16()
  const height = r.u16()
  const strides = []
  const offsets = []
  for (let index = 0; index < PLANE_SLOTS; index++) {
    strides.push(r.u32())
    offsets.push(r.u32())
  }
  const depth = r.u8()
  const bpp = r.u8()
  r.pad(2)
  r.skip(8)
  const stride = strides[0] ?? 0
  const fds = claim_fds(ctx, Math.max(count, 1))
  return import_buffer(ctx, {
    pixmap, drawable, width, height, stride, depth, bpp, strides, offsets,
    fd: fds[0] ?? -1,
  }, fds)
}

const reopen = async (state, fd) => {
  if (!(fd >= 0)) return -1
  const shim = await shim_or_null(state)
  if (shim === null) return -1
  return shim.open(`/proc/self/fd/${fd}`, O_RDONLY | O_CLOEXEC, 0).catch(the_minus_one)
}

const geometry = (pixmap) => {
  const stride = pixmap.stride > 0 ? pixmap.stride : pixmap.width * 4
  return { stride, size: stride * pixmap.height }
}

const buffer_from_pixmap = (ctx, r) => {
  const id = r.u32()
  const pixmap = ctx.res(id, 'pixmap')
  if (pixmap === null) return ctx.error(ERROR.Pixmap, id)
  defer(async () => {
    const fd = await reopen(ctx.state, pixmap.fd ?? -1)
    if (fd < 0) return ctx.client.out.push(ctx.error(ERROR.Implementation, id))
    const { stride, size } = geometry(pixmap)
    return ctx.reply_fd(1, fd, (w) => {
      w.u32(size)
      w.u16(pixmap.width).u16(pixmap.height).u16(stride)
      w.u8(pixmap.depth ?? 24).u8(pixmap.bpp ?? 32).pad(12)
    })
  })
  return null
}

const buffers_from_pixmap = (ctx, r) => {
  const id = r.u32()
  const pixmap = ctx.res(id, 'pixmap')
  if (pixmap === null) return ctx.error(ERROR.Pixmap, id)
  defer(async () => {
    const fd = await reopen(ctx.state, pixmap.fd ?? -1)
    if (fd < 0) return ctx.client.out.push(ctx.error(ERROR.Implementation, id))
    const { stride } = geometry(pixmap)
    return ctx.reply_fd(1, fd, (w) => {
      w.u16(pixmap.width).u16(pixmap.height).pad(4)
      w.u32(0).u32(0)
      w.u8(pixmap.depth ?? 24).u8(pixmap.bpp ?? 32).pad(6)
      w.u32(stride).u32(pixmap.offsets?.[0] ?? 0)
    })
  })
  return null
}

const map_fence = async (state, record, fd) => {
  const shim = await shim_or_null(state)
  if (shim === null) return null
  const pointer = await shim.mmap(PAGE, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0).catch(the_null)
  await shim.close(fd).catch(the_error)
  if (pointer === null) return null
  record.shim = shim
  record.pointer = pointer
  record.fenceValue = await read_fence_value(shim, pointer)
  return pointer
}

const fence_from_fd = (ctx, r) => {
  const drawable = r.u32()
  const fence = r.u32()
  const triggered = r.u8() !== 0
  r.pad(3)
  const state = ctx.state
  const fds = claim_fds(ctx, 1)
  const fd = fds[0] ?? -1
  if (ctx.res(drawable, 'drawable') === null) {
    close_fds(state, fds)
    return ctx.error(ERROR.Drawable, drawable)
  }
  if (state.resources.has(fence)) {
    close_fds(state, fds)
    return ctx.error(ERROR.IDChoice, fence)
  }
  const record = { type: 'fence', id: fence, owner: ctx.client.id, drawable, triggered }
  state.resources.set(fence, record)
  if (fd >= 0) record.ready = map_fence(state, record, fd)
  return null
}

const fd_from_fence = (ctx, r) => {
  r.u32()
  r.u32()
  return ctx.error(ERROR.Implementation, 0)
}

const supported_modifiers = (ctx, r) => {
  r.u32()
  r.u8()
  r.u8()
  r.pad(2)
  return ctx.reply(0, (w) => w.u32(0).u32(0).pad(16))
}

const set_drm_device = (ctx, r) => {
  r.u32()
  r.u32()
  return null
}

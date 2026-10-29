// DRI3 1.4 — buffer sharing with the render node and dmabuf import/export.

import { DRI3 } from '../protocol/dri3.js'
import { import_pixmap } from '../server/pictures.js'

const SERVER_MAJOR = 1
const SERVER_MINOR = 4

export const extension = {
  name: 'DRI3',
  handle(ctx) {
    const r = ctx.req.r
    switch (ctx.req.data) {
      case DRI3.QueryVersion: return query_version(ctx, r)
      case DRI3.Open: return open(ctx, r)
      case DRI3.PixmapFromBuffer: return pixmap_from_buffer(ctx, r)
      case DRI3.BufferFromPixmap: return buffer_from_pixmap(ctx, r)
      case DRI3.FenceFromFD: return fence_from_fd(ctx, r)
      case DRI3.FDFromFence: return fd_from_fence(ctx, r)
      case DRI3.GetSupportedModifiers: return supported_modifiers(ctx, r)
      case DRI3.PixmapFromBuffers: return pixmap_from_buffers(ctx, r)
      case DRI3.BuffersFromPixmap: return buffers_from_pixmap(ctx, r)
      default: return ctx.bad()
    }
  },
}

const query_version = (ctx, r) => {
  const client_major = r.u32()
  const client_minor = r.u32()
  const minor = client_major === SERVER_MAJOR ? Math.min(client_minor, SERVER_MINOR) : SERVER_MINOR
  return ctx.reply(0, (w) => { w.u32(SERVER_MAJOR); w.u32(minor) })
}

const render_fd = (state) => {
  const fn = state.backend?.render_node_fd
  return typeof fn === 'function' ? fn.call(state.backend) : -1
}

const export_fd = (state, pixmap) => {
  const fn = state.backend?.export_pixmap
  return typeof fn === 'function' ? fn.call(state.backend, pixmap) : -1
}

const open = (ctx, r) => {
  r.u32()
  const fd = render_fd(ctx.state)
  if (fd < 0) return ctx.bad()
  return ctx.reply_fd(1, fd, () => {})
}

const pixmap_from_buffer = (ctx, r) => {
  const pixmap = r.u32()
  r.u32()
  r.u32()
  const width = r.u16()
  const height = r.u16()
  const stride = r.u16()
  const depth = r.u8()
  const bpp = r.u8()
  import_pixmap(ctx.state, ctx.client, pixmap, { width, height, stride, depth, bpp, fd: ctx.req.fds?.[0] ?? -1 })
  return null
}

const buffer_from_pixmap = (ctx, r) => {
  const id = r.u32()
  const pixmap = ctx.res(id, 'pixmap') ?? { width: 0, height: 0, stride: 0, depth: 24, bpp: 32 }
  const fd = export_fd(ctx.state, id)
  return ctx.reply_fd(1, fd, (w) => {
    w.u32((pixmap.stride ?? 0) * (pixmap.height ?? 0))
    w.u16(pixmap.width ?? 0).u16(pixmap.height ?? 0)
    w.u16(pixmap.stride ?? 0)
    w.u8(pixmap.depth ?? 24).u8(pixmap.bpp ?? 32).pad(12)
  })
}

const fence_from_fd = (ctx, r) => {
  const drawable = r.u32()
  const fence = r.u32()
  const triggered = r.u8()
  r.pad(3)
  ctx.state.resources.set(fence, { type: 'fence', id: fence, owner: ctx.client.id, drawable, triggered: triggered !== 0, fd: ctx.req.fds?.[0] ?? -1 })
  return null
}

const fd_from_fence = (ctx, r) => {
  r.u32()
  const fence = r.u32()
  const fn = ctx.state.backend?.fence_fd
  const fd = typeof fn === 'function' ? fn.call(ctx.state.backend, fence) : -1
  return ctx.reply_fd(1, fd, () => {})
}

const supported_modifiers = (ctx, r) => {
  r.u32()
  r.u8()
  r.u8()
  r.pad(2)
  return ctx.reply(0, (w) => w.u32(0).u32(0).pad(16))
}

const pixmap_from_buffers = (ctx, r) => {
  const pixmap = r.u32()
  r.u32()
  const count = r.u8()
  r.pad(3)
  const strides = []
  const offsets = []
  for (let i = 0; i < count; i++) { strides.push(r.u32()); offsets.push(r.u32()) }
  const width = r.u16()
  const height = r.u16()
  const depth = r.u8()
  const bpp = r.u8()
  r.pad(2)
  r.skip(8)
  import_pixmap(ctx.state, ctx.client, pixmap, {
    width,
    height,
    stride: strides[0] ?? 0,
    depth,
    bpp,
    strides,
    offsets,
    fd: ctx.req.fds?.[0] ?? -1,
  })
  return null
}

const buffers_from_pixmap = (ctx, r) => {
  const id = r.u32()
  const pixmap = ctx.res(id, 'pixmap') ?? {}
  const stride = pixmap.stride ?? 0
  const size = stride * (pixmap.height ?? 0)
  return ctx.reply_fd(1, export_fd(ctx.state, id), (w) => {
    w.u16(pixmap.width ?? 0).u16(pixmap.height ?? 0).pad(4)
    w.u32(0).u32(0)
    w.u8(pixmap.depth ?? 24).u8(pixmap.bpp ?? 32).pad(6)
    w.u32(stride).u32(pixmap.offsets?.[0] ?? 0).u32(size)
  })
}

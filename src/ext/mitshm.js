// MIT-SHM 1.2 — shared-memory segments and their drawable operations.

import { MIT_SHM, MIT_SHM_ERROR } from '../protocol/mitshm.js'
import { next_id } from '../server/resources.js'

export const extension = {
  name: 'MIT-SHM',
  handle(ctx) {
    const r = ctx.req.r
    switch (ctx.req.data) {
      case MIT_SHM.QueryVersion: return query_version(ctx, r)
      case MIT_SHM.Attach: return attach(ctx, r)
      case MIT_SHM.Detach: return detach(ctx, r)
      case MIT_SHM.PutImage: return put_image(ctx, r)
      case MIT_SHM.GetImage: return get_image(ctx, r)
      case MIT_SHM.CreatePixmap: return create_pixmap(ctx, r)
      case MIT_SHM.AttachFd: return attach_fd(ctx, r)
      case MIT_SHM.CreateSegment: return create_segment(ctx, r)
      default: return ctx.bad()
    }
  },
}

const segments = (state) => state.shm ?? (state.shm = new Map())

const query_version = (ctx, r) => {
  const client_major = r.u16()
  const client_minor = r.u16()
  const [major, minor] = ctx.extension.version
  const version = client_major === major ? [major, Math.min(client_minor, minor)] : (client_major < major ? [client_major, client_minor] : [major, minor])
  return ctx.reply(1, (w) => { w.u32(version[0]); w.u32(version[1]) })
}

const attach = (ctx, r) => {
  const shmid = r.u32()
  const address = r.u32()
  const readOnly = r.u8()
  segments(ctx.state).set(shmid, { address, size: 0, readOnly })
  return null
}

const detach = (ctx, r) => {
  const id = r.u32()
  if (!segments(ctx.state).has(id)) return ctx.error(MIT_SHM_ERROR.BadSeg, id)
  segments(ctx.state).delete(id)
  return null
}

const call_backend = (ctx, method, request) => {
  const fn = ctx.state.backend?.[method]
  if (typeof fn !== 'function') return ctx.bad()
  fn.call(ctx.state.backend, ctx.state, request)
  return null
}

const put_image = (ctx, r) => {
  const drawable = r.u32()
  const gc = r.u32()
  const width = r.u16()
  const height = r.u16()
  const srcX = r.u16()
  const srcY = r.u16()
  const srcWidth = r.u16()
  const srcHeight = r.u16()
  const sendEvent = r.u8()
  r.skip(3)
  const segment = r.u32()
  const offset = r.u32()
  return call_backend(ctx, 'shm_put_image', { drawable, gc, width, height, srcX, srcY, srcWidth, srcHeight, sendEvent, segment, offset })
}

const get_image = (ctx, r) => {
  const drawable = r.u32()
  const x = r.i16()
  const y = r.i16()
  const width = r.u16()
  const height = r.u16()
  const planeMask = r.u32()
  const format = r.u8()
  r.skip(3)
  const segment = r.u32()
  const offset = r.u32()
  return call_backend(ctx, 'shm_get_image', { drawable, x, y, width, height, planeMask, format, segment, offset })
}

const create_pixmap = (ctx, r) => {
  const pixmap = r.u32()
  const drawable = r.u32()
  const width = r.u16()
  const height = r.u16()
  const depth = r.u8()
  r.skip(3)
  const segment = r.u32()
  const offset = r.u32()
  return call_backend(ctx, 'shm_create_pixmap', { pixmap, drawable, width, height, depth, segment, offset })
}

const attach_fd = (ctx, r) => {
  const segment = r.u32()
  const readOnly = r.u8()
  r.skip(3)
  segments(ctx.state).set(segment, { fd: true, size: 0, readOnly })
  return null
}

const create_segment = (ctx, r) => {
  const size = r.u32()
  const access = r.u8()
  r.skip(3)
  const id = next_id(ctx.client)
  const backend = ctx.state.backend
  const fromSegment = backend?.create_shm_segment?.(size)
  const fd = fromSegment ?? backend?.memfd?.(size) ?? undefined
  segments(ctx.state).set(id, { size, fd, access })
  ctx.state.resources.set(id, { type: 'segment', id, owner: ctx.client.id, size, fd, access })
  return ctx.reply(fd === undefined ? 0 : 1, (w) => w.u32(id))
}

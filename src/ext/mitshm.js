// MIT-SHM 1.2 — shared-memory segments and their drawable operations.

import { MIT_SHM, MIT_SHM_ERROR } from '../protocol/mitshm.js'
import { add_resource, next_id } from '../server/resources.js'

import { isPointer, pointerHandle, readMemory } from 'rt:ffi'
import { load_shim } from '../backend/shim.js'
import { renderer_of } from '../server/render_ops.js'
import { drawable_image } from '../server/drawables.js'
import { mark_damage } from '../server/damage.js'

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

const query_version = (ctx) => {
  const [major, minor] = ctx.extension.version
  return ctx.reply(1, (w) => { w.u16(major); w.u16(minor); w.u16(0).u16(0).u8(0).pad(15) })
}

const attach = (ctx, r) => {
  const shmid = r.u32()
  r.u32()
  const readOnly = r.u8()
  segments(ctx.state).set(shmid, { shmid, readOnly: readOnly !== 0, pointer: null, failed: false })
  return null
}

const detach = (ctx, r) => {
  segments(ctx.state).delete(r.u32())
  return null
}

const shim_of = (state) => state.shmShim ?? (state.shmShim = Promise.resolve().then(load_shim))

const segment_pointer = async (state, record) => {
  if (record.pointer !== null || record.failed) return record.pointer
  const shim = await shim_of(state)
  const pointer = await shim.shmat(record.shmid).catch(the_null)
  record.pointer = isPointer(pointer) && pointerHandle(pointer) !== 0 ? pointer : null
  record.failed = record.pointer === null
  return record.pointer
}

const the_null = () => null

const schedule_upload = (ctx, record, request) => {
  const state = ctx.state
  const shim = shim_of(state)
  Promise.resolve().then(async () => {
    const pointer = await segment_pointer(state, record)
    if (pointer === null) return
    const stride = request.width * 4
    const bytes = await readMemory(pointer, request.offset + stride * request.height)
    if (bytes === null) return
    const drawable = state.resources.get(request.drawable)
    const image = drawable === undefined ? null : drawable_image(state, drawable)
    const renderer = renderer_of(state)
    if (image === null || renderer === null) return
    renderer.queue({
      kind: 'upload', image, x: request.srcX, y: request.srcY, width: request.width, height: request.height,
      stride, bytes: bytes.subarray(request.offset),
    })
    mark_damage(state, request.drawable, request.srcX, request.srcY, request.width, request.height)
  }).catch(the_null)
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
  const record = segments(ctx.state).get(segment)
  if (record === undefined) return ctx.error(MIT_SHM_ERROR.BadSeg, segment)
  schedule_upload(ctx, record, { drawable, width, height, srcX, srcY, offset })
  return null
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
  const record = segments(ctx.state).get(segment)
  if (record === undefined) return ctx.error(MIT_SHM_ERROR.BadSeg, segment)
  if (ctx.res(drawable, 'drawable') === null) return ctx.error(9, drawable)
  add_resource(ctx.state, ctx.client, pixmap, { type: 'pixmap', depth, width, height, drawable: true, backend: null })
  schedule_upload(ctx, record, { drawable: pixmap, width, height, srcX: 0, srcY: 0, offset })
  return null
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

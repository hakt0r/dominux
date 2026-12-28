// mitshm — segment lifecycle and pixel round-trips through the real shim.

import { assert, test } from 'test:runner'
import { MIT_SHM } from 'rt:x11/server/protocol/mitshm.js'
import { create_state } from '../src/server/state.js'
import { install_extensions } from '../src/server/extensions.js'
import { create_client, receive, take_output } from '../src/server/connection.js'
import { flush_readbacks } from '../src/server/render_ops.js'
import { load_shim } from '../src/backend/shim.js'
import { i16, request, setup_request, u16, u32 } from './wire.js'

const BPP = 4
const PROT_READ = 1
const PROT_WRITE = 2
const MAP_SHARED = 1
const the_null = () => null

const u8 = (value) => [value & 0xff]
const settle = () => new Promise((resolve) => setTimeout(resolve, 50))

const open = () => {
  const state = create_state({ width: 64, height: 64, config: { noauth: true } })
  state.backend = { headless: true, display: { poll_fds: [] } }
  install_extensions(state)
  const client = create_client(state, 0, 'test')
  receive(state, client, setup_request())
  take_output(client)
  return { state, client }
}

const major = (state) => state.byName.get('MIT-SHM').major
const packet = (state, minor, body) => request(major(state), minor, body)

const deliver = async (state, client, frame, fds = []) => {
  receive(state, client, frame, fds)
  await settle()
  await flush_readbacks(state)
  return take_output(client)
}

const attach_body = (shmseg, shmid, readOnly = 0) => [...u32(shmseg), ...u32(shmid), readOnly, 0, 0, 0]
const attach_fd_body = (shmseg, readOnly = 0) => [...u32(shmseg), readOnly, 0, 0, 0]
const detach_body = (shmseg) => [...u32(shmseg)]
const create_segment_body = (shmseg, size) => [...u32(shmseg), ...u32(size), 0, 0, 0, 0]

const put_body = (drawable, width, height, shmseg, offset, depth = 24, sendEvent = 0, format = 2) => [
  ...u32(drawable),
  ...u32(0),
  ...u16(width),
  ...u16(height),
  ...u16(0),
  ...u16(0),
  ...u16(width),
  ...u16(height),
  ...i16(0),
  ...i16(0),
  ...u8(depth),
  format,
  sendEvent ? 1 : 0,
  0,
  ...u32(shmseg),
  ...u32(offset),
]

const get_body = (drawable, width, height, shmseg, offset, format = 2) => [
  ...u32(drawable),
  ...i16(0),
  ...i16(0),
  ...u16(width),
  ...u16(height),
  ...u32(0xffffffff),
  ...u8(format),
  0,
  0,
  0,
  ...u32(shmseg),
  ...u32(offset),
]

const create_pixmap_body = (pixmap, drawable, width, height, depth, shmseg, offset) => [
  ...u32(pixmap),
  ...u32(drawable),
  ...u16(width),
  ...u16(height),
  ...u8(depth),
  0,
  0,
  0,
  ...u32(shmseg),
  ...u32(offset),
]

const add_drawable = (state, client, id, width, height, depth = 24) => {
  const record = { type: 'pixmap', id, owner: client.id, width, height, depth, drawable: true, visual: 0x21 }
  state.resources.set(id, record)
  return record
}

const write_segment = async (shim, shmid, offset, bytes) => {
  const pointer = await shim.shmat_flags(shmid, 0)
  const at = await shim.ptr_offset(pointer, offset)
  await shim.write_bytes(at, bytes)
  await shim.shmdt(pointer)
}

const read_segment = async (shim, shmid, offset, length) => {
  const pointer = await shim.shmat_flags(shmid, 0)
  const at = await shim.ptr_offset(pointer, offset)
  const bytes = await shim.read_bytes(at, length)
  await shim.shmdt(pointer)
  return bytes
}

const bad_seg = (state) => state.byName.get('MIT-SHM').firstError

const is_error = (output, code) => {
  assert.ok(output !== null, 'expected an error packet')
  assert.equal(output.bytes[0], 0, 'packet type is Error')
  assert.equal(output.bytes[1], code, `error code ${code}`)
  return output
}

const shim = await load_shim().catch(the_null)

const reply_field = (bytes, offset, size) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return size === 4 ? view.getUint32(offset, true) : view.getUint16(offset, true)
}

const seeded = async (width, height, source) => {
  const opened = open()
  const shmid = await shim.shm_new(4096)
  const shmseg = opened.client.base | 0x1c0
  const drawable = opened.client.base | 0x1c1
  await write_segment(shim, shmid, 0, source)
  await deliver(opened.state, opened.client, packet(opened.state, MIT_SHM.Attach, attach_body(shmseg, shmid)))
  add_drawable(opened.state, opened.client, drawable, width, height)
  await deliver(
    opened.state,
    opened.client,
    packet(opened.state, MIT_SHM.PutImage, put_body(drawable, width, height, shmseg, 0)),
  )
  return { ...opened, shmid, shmseg, drawable }
}

const clipped_put_body = (
  drawable,
  gc,
  totalWidth,
  totalHeight,
  srcX,
  srcY,
  srcWidth,
  srcHeight,
  dstX,
  dstY,
  shmseg,
  offset,
  depth = 24,
  format = 2,
) => [
  ...u32(drawable),
  ...u32(gc),
  ...u16(totalWidth),
  ...u16(totalHeight),
  ...u16(srcX),
  ...u16(srcY),
  ...u16(srcWidth),
  ...u16(srcHeight),
  ...i16(dstX),
  ...i16(dstY),
  ...u8(depth),
  format,
  0,
  0,
  ...u32(shmseg),
  ...u32(offset),
]

export {
  add_drawable,
  attach_body,
  attach_fd_body,
  bad_seg,
  BPP,
  clipped_put_body,
  create_pixmap_body,
  create_segment_body,
  deliver,
  detach_body,
  get_body,
  is_error,
  major,
  MAP_SHARED,
  open,
  packet,
  PROT_READ,
  PROT_WRITE,
  put_body,
  read_segment,
  reply_field,
  seeded,
  settle,
  shim,
  the_null,
  u8,
  write_segment,
}

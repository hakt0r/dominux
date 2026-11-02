// The presentation path shared by the bar and the tray popup. A surface is
// exported once as a dma-buf and imported by the X server with DRI3; each frame
// is sent to the window with Present.Pixmap. No pixel travels through the CPU.

import { dri3, present as present_wire } from 'rt:x11'
import { query_extension, query_extension_reply } from 'rt:x11/wire.js'

const DRI3_NAME = 'DRI3'
const PRESENT_NAME = 'PRESENT'
const FIRST_SLOT = 4
const SLOT_COUNT = 8
const OPTIONS = present_wire.PRESENT_OPTION.Async | present_wire.PRESENT_OPTION.Copy
const the_error = (error) => error

const extension_major = async (connection, name) => {
  const reply = await connection.roundtrip(query_extension(name))
  const info = query_extension_reply(reply)
  if (!info.present) throw new Error(`${name} is not advertised by the X server`)
  return info.major
}

const negotiate = async (connection) => {
  const dri3_major = await extension_major(connection, DRI3_NAME)
  const present_major = await extension_major(connection, PRESENT_NAME)
  await connection.roundtrip(dri3.query_version(dri3_major))
  await connection.roundtrip(dri3.open(dri3_major, connection.root))
  await connection.roundtrip(present_wire.query_version(present_major))
  return { dri3: dri3_major, present: present_major }
}

const next_pixmap = (state) => {
  const pixmap = state.id_base | (FIRST_SLOT + state.slot)
  state.slot = (state.slot + 1) % SLOT_COUNT
  return pixmap
}

const release_attachment = async (state) => {
  if (state.attachment === null) return null
  const fd = state.attachment.fd
  state.attachment = null
  if (fd >= 0) await state.connection.shim.close(fd).catch(the_error)
  return null
}

const import_buffer = async (state, surface) => {
  const exported = await surface.export()
  if (exported instanceof Error) throw exported
  const pixmap = next_pixmap(state)
  const packet = dri3.pixmap_from_buffer(state.dri3, {
    pixmap,
    drawable: state.window,
    size: exported.stride * exported.height,
    width: exported.width,
    height: exported.height,
    stride: exported.stride,
    depth: state.depth,
    bpp: 32,
  })
  await dri3.send_with_fds(state.connection, packet, [exported.fd])
  return { pixmap, fd: exported.fd, width: exported.width, height: exported.height }
}

const attach = async (state, surface) => {
  if (state.attachment !== null) return state.attachment
  state.attachment = await import_buffer(state, surface)
  return state.attachment
}

const refresh = async (state, surface) => {
  if (state.attachment === null) return attach(state, surface)
  if (state.attachment.width === surface.width && state.attachment.height === surface.height) return state.attachment
  await release_attachment(state)
  return attach(state, surface)
}

const present_frame = async (state, surface) => {
  const attachment = await refresh(state, surface)
  state.serial = (state.serial + 1) >>> 0
  const packet = present_wire.pixmap(state.present, {
    window: state.window,
    pixmap: attachment.pixmap,
    serial: state.serial,
    options: OPTIONS,
  })
  await state.connection.send(packet)
  return true
}

export const create_presenter = async ({ connection, window, depth = 24, surface }) => {
  const majors = await negotiate(connection)
  const state = {
    connection,
    window,
    depth,
    dri3: majors.dri3,
    present: majors.present,
    id_base: connection.id_base,
    slot: 0,
    serial: 0,
    attachment: null,
  }
  await attach(state, surface)
  // The first pixmap import raises any DRI3 error asynchronously; a roundtrip
  // here turns it into a failure the caller can report instead of a blank window.
  await connection.roundtrip(query_extension(PRESENT_NAME))
  return {
    present: () => present_frame(state, surface),
    close: () => release_attachment(state),
  }
}

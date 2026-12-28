// shm — Pulse memfd SHM control metadata and pstream shm frame helpers.

import {
  COMMAND_REGISTER_MEMFD_SHMID,
  FRAME_FLAG_SHMDATA,
  FRAME_FLAG_SHMDATA_MEMFD_BLOCK,
  FRAME_FLAG_SHMMASK,
  FRAME_FLAG_SHMWRITABLE,
  INVALID_INDEX,
  PSTREAM_SHM_INFO_SIZE,
} from './constants.js'
import { create_reader, create_writer } from './tagstruct.js'

const is_u32 = (value) => Number.isInteger(value) && value >= 0 && value <= 0xffffffff

export const encode_shm_info = (info) => {
  if (info === null || typeof info !== 'object') return new Error('audio: shm info must be an object')
  const { block_id, shm_id, index, length } = info
  if (![block_id, shm_id, index, length].every(is_u32)) return new Error('audio: invalid shm info')
  const bytes = new Uint8Array(PSTREAM_SHM_INFO_SIZE)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, block_id, false)
  view.setUint32(4, shm_id, false)
  view.setUint32(8, index, false)
  view.setUint32(12, length, false)
  return bytes
}

export const decode_shm_info = (bytes, offset = 0) => {
  if (!(bytes instanceof Uint8Array)) return new Error('audio: shm info expects bytes')
  if (!Number.isInteger(offset) || offset < 0 || offset + PSTREAM_SHM_INFO_SIZE > bytes.length) {
    return new Error('audio: shm info is truncated')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset + offset, PSTREAM_SHM_INFO_SIZE)
  return {
    block_id: view.getUint32(0, false),
    shm_id: view.getUint32(4, false),
    index: view.getUint32(8, false),
    length: view.getUint32(12, false),
  }
}

export const shm_flags = (options = {}) => {
  const memfd = options.memfd === true ? FRAME_FLAG_SHMDATA_MEMFD_BLOCK : 0
  const writable = options.writable === true ? FRAME_FLAG_SHMWRITABLE : 0
  return (FRAME_FLAG_SHMDATA | memfd | writable) >>> 0
}

export const is_shm_frame = (frame) =>
  frame !== null && frame !== undefined && (((frame.flags ?? 0) & FRAME_FLAG_SHMMASK) & FRAME_FLAG_SHMDATA) !== 0

export const shm_info_from_frame = (frame) => {
  if (!is_shm_frame(frame)) return new Error('audio: frame carries no shm payload')
  if (!(frame.payload instanceof Uint8Array) || frame.payload.length !== PSTREAM_SHM_INFO_SIZE) {
    return new Error('audio: shm frame must carry shm info')
  }
  return decode_shm_info(frame.payload, 0)
}

export const register_memfd_payload = (shm_id) => {
  if (!is_u32(shm_id)) return new Error('audio: invalid shm id')
  const writer = create_writer()
  writer.u32(COMMAND_REGISTER_MEMFD_SHMID)
  writer.u32(INVALID_INDEX)
  writer.u32(shm_id)
  return writer.bytes()
}

export const parse_register_memfd_payload = (bytes) => {
  if (!(bytes instanceof Uint8Array)) return new Error('audio: register shm payload must be bytes')
  const reader = create_reader(bytes)
  const command = reader.read_u32()
  if (!command.ok || command.value !== COMMAND_REGISTER_MEMFD_SHMID) {
    return new Error('audio: expected REGISTER_MEMFD_SHMID command')
  }
  const tag = reader.read_u32()
  if (!tag.ok) return new Error('audio: truncated register shm payload')
  const shm_id = reader.read_u32()
  if (!shm_id.ok || !is_u32(shm_id.value) || !reader.eof()) {
    return new Error('audio: invalid register shm payload')
  }
  return { tag: tag.value, shm_id: shm_id.value }
}


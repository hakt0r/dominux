import { expect_block } from 'rt:os'
import { load_shim } from '../backend/shim.js'
import { the_error } from '../async.js'
const POLLIN = 1, POLLERR = 8, POLLHUP = 16, ENTRY_BYTES = 8, MAX_FDS = 512
const WAKE_MASK = POLLIN | POLLERR | POLLHUP

const valid_fds = (fds) =>
  fds.filter((fd) => Number.isInteger(fd) && fd >= 0).slice(0, MAX_FDS)

export const create_fd_wait = () => {
  let shim = null, block = null, capacity = 0, failed = false
  const memory_for = async (count) => {
    if (shim === null) {
      const loaded = await load_shim().catch(the_error)
      if (loaded instanceof Error) {
        failed = true
        return null
      }
      shim = loaded
    }
    if (block !== null && capacity >= count) return block
    if (block !== null) await shim.free(block).catch(the_error)
    capacity = Math.max(64, count)
    block = await shim.alloc(capacity * ENTRY_BYTES).catch(the_error)
    if (block instanceof Error) {
      block = null
      failed = true
      return null
    }
    return block
  }
  const pack = (fds) => {
    const bytes = new Uint8Array(fds.length * ENTRY_BYTES), view = new DataView(bytes.buffer)
    for (let index = 0; index < fds.length; index += 1) {
      view.setInt32(index * ENTRY_BYTES, fds[index], true)
      view.setInt16(index * ENTRY_BYTES + 4, POLLIN, true)
      view.setInt16(index * ENTRY_BYTES + 6, 0, true)
    }
    return bytes
  }
  const ready_of = (fds, bytes) => {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), ready = new Set()
    for (let index = 0; index < fds.length; index += 1) {
      if ((view.getInt16(index * ENTRY_BYTES + 6, true) & WAKE_MASK) !== 0) ready.add(fds[index])
    }
    return ready
  }
  return async (fds, timeout_ms) => {
    if (failed) return null
    const list = valid_fds(fds)
    if (list.length === 0) return null
    const block_at = await memory_for(list.length)
    if (block_at === null) return null
    await shim.write_bytes(block_at, pack(list)).catch(the_error)
    expect_block(Math.max(0, timeout_ms) + 5)
    const count = await Promise.resolve().then(() => shim.poll(block_at, list.length, Math.max(0, timeout_ms)))
      .catch(the_error)
    if (count instanceof Error) return null
    if (Number(count) <= 0) return new Set()
    const bytes = await shim.read_bytes(block_at, list.length * ENTRY_BYTES).catch(the_error)
    return bytes instanceof Error ? null : ready_of(list, bytes)
  }
}

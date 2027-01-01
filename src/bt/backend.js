import { DXBT, open_bt_backend } from '../backend/bt.js'
import { FD, waitAny } from 'rt:os'
import { attempt } from '../async.js'
export { BT_ABI_VERSION, BT_LIBRARY, BT_SYMBOLS, candidate_libraries, DXBT, open_bt_backend } from '../backend/bt.js'
const call = (fn) => (typeof fn === 'function' ? attempt(fn) : Promise.resolve(undefined))
export const open_mgmt_transport = async ({ open_backend = null, now = Date.now } = {}) => {
  const backend = await attempt(() => (open_backend ?? open_bt_backend)())
  if (backend instanceof Error || backend == null) return backend
  const started = await call(() => backend.start())
  if (started instanceof Error) {
    await call(() => backend.unload())
    return started
  }
  const opened = await call(() => backend.mgmt_open())
  if (opened instanceof Error) {
    await call(() => backend.stop())
    await call(() => backend.unload())
    return opened
  }
  const handlers = new Set()
  const mgmt_fd = Number.isInteger(opened) && opened >= 0 ? opened : null
  const READ_EVENTS = FD.READABLE | FD.ERROR | FD.HANGUP | FD.PEER_HANGUP
  const transport = {
    backend,
    now,
    fd: mgmt_fd,
    async wait(timeout_ms = null, signal = null) {
      if (mgmt_fd === null) return false
      const settings = {}
      if (Number.isFinite(timeout_ms) && timeout_ms >= 0) settings.timeout = Math.max(0, Math.ceil(timeout_ms))
      if (signal !== null && signal !== undefined) settings.signal = signal
      const ready = await call(() => waitAny([{ fd: mgmt_fd, events: READ_EVENTS }], settings))
      return Array.isArray(ready) && ready.length > 0
    },
    async send(frame) {
      const reply = await call(() => backend.mgmt_send(frame))
      return reply instanceof Error ? reply : undefined
    },
    on_data(handler) {
      handlers.add(handler)
      return () => {
        handlers.delete(handler)
      }
    },
    async pump() {
      const chunk = await call(() => backend.mgmt_recv())
      if (chunk instanceof Error) return chunk.code === DXBT.AGAIN ? 0 : chunk
      if (chunk instanceof Uint8Array && chunk.length > 0) { for (const handler of [...handlers]) handler(chunk) }
      return chunk instanceof Uint8Array ? chunk.length : 0
    },
    async close() {
      await call(() => backend.stop())
      await call(() => backend.unload())
      handlers.clear()
    },
  }
  return { transport, backend }
}

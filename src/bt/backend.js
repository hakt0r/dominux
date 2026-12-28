import { DXBT, open_bt_backend } from '../backend/bt.js'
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
  const transport = {
    backend,
    now,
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

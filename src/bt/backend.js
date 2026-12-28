import { DXBT, open_bt_backend } from '../backend/bt.js'

export {
  BT_ABI_VERSION, BT_LIBRARY, BT_SYMBOLS, DXBT, candidate_libraries, open_bt_backend,
} from '../backend/bt.js'

const the_error = (error) => error

const call = (fn) => {
  if (typeof fn !== 'function') return Promise.resolve(undefined)
  return Promise.resolve().then(() => fn()).catch(the_error)
}

export const open_mgmt_transport = async ({ open_backend = null, now = Date.now } = {}) => {
  const opener = open_backend ?? (() => open_bt_backend())
  const backend = await Promise.resolve().then(() => opener()).catch(the_error)
  if (backend instanceof Error) return backend
  if (backend === null || backend === undefined) return null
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
      if (chunk instanceof Error) {
        if (chunk.code === DXBT.AGAIN) return 0
        return chunk
      }
      if (chunk instanceof Uint8Array && chunk.length > 0) {
        for (const handler of [...handlers]) handler(chunk)
      }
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


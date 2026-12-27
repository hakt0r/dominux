// popup — JS adapter over the native WebKitGTK popup in libdominux.so. The
// native side owns one window and one GTK thread; this module owns the buffer
// `dx_popup_poll` writes into, the one-popup-at-a-time rule and the GPU
// presentation of each accepted frame.

import { load_shim } from '../backend/shim.js'
import { create_frame_pipe } from './frames.js'
import { mark, now } from './timing.js'

export const POLL_CAPACITY = 8192
const UNMATCHED_LIMIT = 3

const the_error = (error) => error
const decoder = new TextDecoder()

const parse_json = (text) => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

export const parse_message = (text) => {
  const value = parse_json(String(text ?? ''))
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null
}

const settle = async (thunk) => {
  const value = await Promise.resolve().then(thunk).catch(the_error)
  return value instanceof Error ? null : value
}

let loading = null

const open_shim = async () => {
  const shim = await load_shim()
  const buffer = await shim.alloc(POLL_CAPACITY)
  return { shim, buffer }
}

const shim_once = () => {
  if (loading === null) {
    loading = open_shim().catch((error) => {
      loading = null
      throw error
    })
  }
  return loading
}

const shim_of = () => shim_once().then(({ shim }) => shim)

const shim_native = {
  async open(document, x, y, width, height) {
    const { shim } = await shim_once()
    return shim.popup_open(document, x, y, width, height)
  },
  async update(document) {
    const { shim } = await shim_once()
    return shim.popup_update(document)
  },
  async prefetch(document, width, height) {
    const { shim } = await shim_once()
    return shim.popup_prefetch(document, width, height)
  },
  async move(x, y, width, height) {
    const { shim } = await shim_once()
    return shim.popup_move(x, y, width, height)
  },
  async eval(script) {
    const { shim } = await shim_once()
    return shim.popup_eval(script)
  },
  async grab(enable) {
    const { shim } = await shim_once()
    return shim.popup_grab(enable)
  },
  async show() {
    const { shim } = await shim_once()
    return shim.popup_show()
  },
  async close() {
    const { shim } = await shim_once()
    return shim.popup_close()
  },
  async poll() {
    const { shim, buffer } = await shim_once()
    const count = Number(await shim.popup_poll(buffer, POLL_CAPACITY))
    if (count <= 0) return null
    return decoder.decode(await shim.read_bytes(buffer, count))
  },
  async frame(buffer, capacity, meta) {
    const { shim } = await shim_once()
    return shim.popup_frame(buffer, capacity, meta)
  },
  async alive() {
    const { shim } = await shim_once()
    return shim.popup_alive()
  },
}

export const create_popup = ({ native = shim_native, device = null, frames = null } = {}) => {
  const pipe = frames ?? create_frame_pipe({ native, shim_of, device })
  let current = null
  let geometry_of = null
  let expected = null
  let unmatched = 0
  let opened_at = 0
  let open_seq = 0
  let chain = Promise.resolve()

  const serialize = (task) => {
    const run = chain.then(task, task)
    chain = run.catch(the_error)
    return run
  }

  const settled = (message) =>
    expected !== null && message.width === expected.width && message.height === expected.height

  // Only a frame at the size the host asked for may reach the screen. The first
  // snapshot is laid out at the estimated height, and showing it means the menu
  // jumps (and blanks) when the real height arrives; during a switch it means
  // the new menu paints at the old menu's size. A frame that never agrees with
  // the request is still shown after a few tries, so a menu cannot fail to open.
  const present = async (message) => {
    if (!settled(message) && ++unmatched < UNMATCHED_LIMIT) return null
    unmatched = 0
    mark('frame', `${message.width}x${message.height} seq=${message.seq} +${(now() - opened_at).toFixed(2)}ms`)
    mark('frame-deliver', `${message.width}x${message.height}`)
    const outcome = await pipe.deliver(message, geometry_of).catch(the_error)
    mark('frame-delivered')
    if (outcome instanceof Error) {
      console.error(`dominux popup: frame present failed: ${outcome.message}`)
    } else if (outcome !== null) {
      mark('present', `+${(now() - opened_at).toFixed(2)}ms`)
      await settle(() => native.show())
      mark('mapped', `+${(now() - opened_at).toFixed(2)}ms`)
    }
    return outcome
  }

  const make_handle = (seq) => {
    let closed = false
    const handle = {
      get closed() {
        return closed
      },
      async update(document) {
        if (closed) return false
        const code = await settle(() => native.update(document))
        return code !== null && Number(code) >= 0
      },
      async move({ x, y, width, height }) {
        if (closed) return false
        expected = { width, height }
        const value = await Promise.resolve().then(() => native.move(x, y, width, height)).catch((error) => error)
        if (value instanceof Error) {
          console.error('dominux popup: move failed', value.message)
          return false
        }
        if (value === null || Number(value) < 0) {
          console.error('dominux popup: move rejected', value)
          return false
        }
        return true
      },
      async eval(script) {
        if (closed) return false
        const code = await settle(() => native.eval(script))
        return code !== null && Number(code) >= 0
      },
      async grab(enable = true) {
        if (closed) return false
        const code = await settle(() => native.grab(enable))
        return code !== null && Number(code) >= 0
      },
      async poll() {
        if (closed) return null
        const text = await settle(() => native.poll())
        if (typeof text !== 'string') return null
        mark('poll-reply', text.slice(0, 60))
        const message = parse_message(text)
        if (message !== null && message.type === 'frame') await present(message)
        return message
      },
      async alive() {
        if (closed) return false
        const value = await settle(() => native.alive())
        return value !== null && Number(value) !== 0
      },
      _close_now: async () => {
        if (closed) return true
        closed = true
        if (current === handle) current = null
        const code = await settle(() => native.close())
        if (seq === open_seq && typeof pipe.close === 'function') {
          await Promise.resolve().then(() => pipe.close()).catch(the_error)
        }
        return code !== null && Number(code) >= 0
      },
      close() {
        if (closed) return Promise.resolve(true)
        return serialize(() => handle._close_now())
      },
    }
    return handle
  }

  const open = ({ document, x, y, width, height }) => {
    open_seq += 1
    const seq = open_seq
    return serialize(async () => {
      if (seq !== open_seq) return null
      expected = { width, height }
      unmatched = 0
      opened_at = now()
      if (current !== null) await current._close_now()
      if (typeof native.frame === 'function') {
        // A resident popup re-announces the frame it was showing; the first frame
        // of a fresh open must be presented again even at the same sequence.
        pipe.reset()
        Promise.resolve().then(() => pipe.warm()).catch(the_error)
      }
      if (seq !== open_seq) return null
      const code = await settle(() => native.open(document, x, y, width, height))
      if (code === null || Number(code) < 0) return null
      if (seq !== open_seq) return null
      mark('open', `+${(now() - opened_at).toFixed(2)}ms`)
      const handle = make_handle(seq)
      current = handle
      return handle
    })
  }

  const prefetch = async (document, width, height) => {
    const code = await settle(() => native.prefetch(document, width, height))
    return code !== null && Number(code) >= 0
  }

  return { open, prefetch, set_geometry: (fn) => { geometry_of = fn } }
}

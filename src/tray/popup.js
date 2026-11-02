// popup — JS adapter over the native WebKitGTK popup in libdominux.so. The
// native side owns one window and one GTK thread; this module owns the buffer
// `dx_popup_poll` writes into, the one-popup-at-a-time rule and the GPU
// presentation of each accepted frame.

import { load_shim } from '../backend/shim.js'
import { create_frame_pipe } from './frames.js'

export const POLL_CAPACITY = 8192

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

const sleep_ms = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// The Show job runs on the GTK thread; the final Present must not outrun it.
const wait_mapped = async (native) => {
  for (let attempt = 0; attempt < 24; attempt++) {
    if (await settle(() => native.alive()) === true) return true
    await sleep_ms(4)
  }
  return false
}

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

export const create_popup = ({ native = shim_native, frames = create_frame_pipe({ native, shim_of }) } = {}) => {
  let current = null
  let geometry_of = null

  // The frame, not the size message, decides when the window may change shape:
  // resizing earlier shows the old pixmap stretched into the new window.
  const present = async (message) => {
    const outcome = await frames.deliver(message, geometry_of).catch(the_error)
    if (outcome instanceof Error) {
      console.error(`dominux popup: frame present failed: ${outcome.message}`)
    } else if (outcome !== null) {
      // The first Present lands while the window is still unmapped, where the
      // server has nowhere to keep it; mapping then presenting again is what
      // makes the very first composited frame already correct.
      await settle(() => native.show())
      await wait_mapped(native)
      await settle(() => frames.represent())
    }
    return outcome
  }

  const make_handle = () => {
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
        const message = parse_message(text)
        if (message !== null && message.type === 'frame') await present(message)
        return message
      },
      async alive() {
        if (closed) return false
        const value = await settle(() => native.alive())
        return value !== null && Number(value) !== 0
      },
      async close() {
        if (closed) return true
        closed = true
        if (current === handle) current = null
        const code = await settle(() => native.close())
        return code !== null && Number(code) >= 0
      },
    }
    return handle
  }

  const open = async ({ document, x, y, width, height }) => {
    if (current !== null) await current.close()
    if (typeof native.frame === 'function') {
      // A resident popup re-announces the frame it was showing; the first frame
      // of a fresh open must be presented again even at the same sequence.
      frames.reset()
      frames.warm()
    }
    const code = await settle(() => native.open(document, x, y, width, height))
    if (code === null || Number(code) < 0) return null
    current = make_handle()
    return current
  }

  const prefetch = async (document, width, height) => {
    const code = await settle(() => native.prefetch(document, width, height))
    return code !== null && Number(code) >= 0
  }

  return { open, prefetch, set_geometry: (fn) => { geometry_of = fn } }
}

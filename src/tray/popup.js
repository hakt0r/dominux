import { FD, waitFd } from 'rt:os'
import { the_error } from '../async.js'
import { load_shim } from '../backend/shim.js'
import { create_frame_pipe } from './frames.js'
import { mark, now } from './timing.js'
const POLL_CAPACITY = 8192
const NO_FD = -1
const READ_EVENTS = FD.READABLE | FD.HANGUP | FD.ERROR
const UNMATCHED_LIMIT = 3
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
const DOCUMENT_SEQ = /window\.__dominux_seq=(\d+)/
const document_seq_of = (document) => {
  const match = DOCUMENT_SEQ.exec(String(document ?? ''))
  return match === null ? null : Number(match[1])
}
const settle = async (thunk) => {
  const value = await Promise.resolve().then(thunk).catch(the_error)
  return value instanceof Error ? null : value
}
let loading = null
const open_shim = async () => {
  const shim = await load_shim()
  return { shim, buffer: await shim.alloc(POLL_CAPACITY) }
}
const fd_of = async (native) => {
  const reader = native.event_fd ?? native.fd ?? native.popup_event_fd ?? native.popup_fd ?? null
  if (reader === null || reader === undefined) return NO_FD
  const value = typeof reader === 'function'
    ? await Promise.resolve().then(() => reader()).catch(the_error)
    : reader
  if (value instanceof Error) return NO_FD
  const fd = Number(value)
  return Number.isInteger(fd) && fd >= 0 ? fd : NO_FD
}
const signal_scope = (base, extra) => {
  const signals = [base, extra].filter((signal) => signal !== null && signal !== undefined)
  if (signals.length === 0) return { signal: undefined, dispose: () => {} }
  if (signals.length === 1) return { signal: signals[0], dispose: () => {} }
  const controller = new AbortController()
  const listeners = signals.map((signal) => {
    const listener = () => controller.abort(signal.reason)
    signal.addEventListener('abort', listener, { once: true })
    return [signal, listener]
  })
  if (signals.some((signal) => signal.aborted)) controller.abort()
  return {
    signal: controller.signal,
    dispose: () => {
      for (const [signal, listener] of listeners) signal.removeEventListener('abort', listener)
    },
  }
}
const open_failed = (error) => {
  loading = null
  throw error
}
const shim_once = () => {
  if (loading === null) loading = open_shim().catch(open_failed)
  return loading
}
const shim_of = () => shim_once().then(({ shim }) => shim)
const on_shim = (run) => async (...args) => {
  const { shim } = await shim_once()
  return run(shim, ...args)
}
const shim_native = {
  open: on_shim((shim, document, x, y, width, height) => shim.popup_open(document, x, y, width, height)),
  update: on_shim((shim, document) => shim.popup_update(document)),
  prefetch: on_shim((shim, document, width, height) => shim.popup_prefetch(document, width, height)),
  move: on_shim((shim, x, y, width, height) => shim.popup_move(x, y, width, height)),
  eval: on_shim((shim, script) => shim.popup_eval(script)),
  grab: on_shim((shim, enable) => shim.popup_grab(enable)),
  show: on_shim((shim) => shim.popup_show()),
  close: on_shim((shim) => shim.popup_close()),
  async poll() {
    const { shim, buffer } = await shim_once()
    const count = Number(await shim.popup_poll(buffer, POLL_CAPACITY))
    return count <= 0 ? null : decoder.decode(await shim.read_bytes(buffer, count))
  },
  frame: on_shim((shim, buffer, capacity, meta) => shim.popup_frame(buffer, capacity, meta)),
  alive: on_shim((shim) => shim.popup_alive()),
  event_fd: on_shim((shim) => shim.popup_event_fd()),
  fd: on_shim((shim) => shim.popup_event_fd()),
}
export const create_popup = ({ native = shim_native, device = null, frames = null } = {}) => {
  const pipe = frames ?? create_frame_pipe({ native, shim_of, device })
  let current = null
  let expected = null
  let committed = null
  let target = null
  let pending = null
  let last_moved = null
  let moving = false
  let document_seq = null
  let unmatched = 0
  let opened_at = 0
  let open_seq = 0
  let chain = Promise.resolve()
  const event_fd = () => fd_of(native)
  const serialize = (task) => {
    const run = chain.then(task, task)
    chain = run.catch(the_error)
    return run
  }
  const box_of = ({ x, y, width, height }) => ({ x, y, width, height })
  const same_box = (a, b) =>
    a !== null && b !== null && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
  const settled = (message) =>
    expected !== null && message.width === expected.width && message.height === expected.height
  const native_move = async (box) => {
    const value = await Promise.resolve()
      .then(() => native.move(box.x, box.y, box.width, box.height))
      .catch(the_error)
    if (value instanceof Error) {
      console.error('dominux popup: move failed', value.message)
      return false
    }
    if (value === null || Number(value) < 0) {
      console.error('dominux popup: move rejected', value)
      return false
    }
    last_moved = box
    return true
  }
  const commit_pending = async () => {
    if (pending === null) return true
    const box = pending
    const moved = await native_move(box)
    if (!moved) return false
    committed = box
    pending = null
    return true
  }
  const present_before = async () => {
    const committed = await commit_pending()
    if (!committed) throw new Error('the popup geometry could not be committed')
    return null
  }
  const frame_for_document = (message) =>
    message.doc === undefined || document_seq === null || Number(message.doc) === document_seq
  // Only a frame at the size the host asked for may reach the screen; a frame
  // that never agrees is still shown after a few tries so a menu cannot fail to open.
  const present = async (message) => {
    if (moving || !frame_for_document(message)) return null
    const mismatched = !settled(message)
    if (mismatched && (pending !== null || ++unmatched < UNMATCHED_LIMIT)) return null
    unmatched = 0
    mark('frame', `${message.width}x${message.height} seq=${message.seq} +${(now() - opened_at).toFixed(2)}ms`)
    mark('frame-deliver', `${message.width}x${message.height}`)
    const outcome = await pipe.deliver(message, present_before).catch(the_error)
    mark('frame-delivered')
    if (outcome instanceof Error) console.error(`dominux popup: frame present failed: ${outcome.message}`)
    else if (outcome !== null) {
      mark('present', `+${(now() - opened_at).toFixed(2)}ms`)
      await settle(() => native.show())
      mark('mapped', `+${(now() - opened_at).toFixed(2)}ms`)
    }
    return outcome
  }
  const make_handle = (seq) => {
    let closed = false
    const closer = new AbortController()
    const ok = (code) => code !== null && Number(code) >= 0
    const handle = {
      get closed() {
        return closed
      },
      async update(document) {
        if (closed) return false
        document_seq = document_seq_of(document)
        return ok(await settle(() => native.update(document)))
      },
      async move(box) {
        if (closed) return false
        const next = box_of(box)
        expected = { width: next.width, height: next.height }
        if (same_box(next, target) && pending !== null) return true
        if (same_box(next, committed) && same_box(next, target) && pending === null && same_box(next, last_moved)) {
          return true
        }
        target = next
        unmatched = 0
        moving = true
        const moved = await native_move(next)
        moving = false
        if (!moved) return false
        pending = same_box(next, committed) ? null : next
        return true
      },
      async eval(script) {
        return closed ? false : ok(await settle(() => native.eval(script)))
      },
      async grab(enable = true) {
        return closed ? false : ok(await settle(() => native.grab(enable)))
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
      async fd() {
        return closed ? NO_FD : event_fd()
      },
      async event_fd() {
        return closed ? NO_FD : event_fd()
      },
      async wait(options = {}) {
        if (closed) return false
        const fd = await event_fd()
        if (!(fd >= 0) || closed) return false
        const scope = signal_scope(closer.signal, options.signal ?? null)
        const settings = {}
        if (options.timeout !== undefined && options.timeout !== null) {
          settings.timeout = Math.max(0, Math.ceil(Number(options.timeout) || 0))
        }
        if (scope.signal !== undefined) settings.signal = scope.signal
        const revents = await waitFd(fd, READ_EVENTS, settings).catch(the_error)
        scope.dispose()
        return !closed && !(revents instanceof Error) && Number(revents) >= 0
      },
      _close_now: async () => {
        if (closed) return true
        closed = true
        closer.abort()
        if (current === handle) {
          current = null
          expected = null
          committed = null
          target = null
          pending = null
          last_moved = null
          moving = false
          document_seq = null
          unmatched = 0
        }
        const code = await settle(() => native.close())
        if (seq === open_seq && typeof pipe.close === 'function') {
          await Promise.resolve().then(() => pipe.close())
            .catch(the_error)
        }
        return ok(code)
      },
      close() {
        return closed ? Promise.resolve(true) : serialize(() => handle._close_now())
      },
    }
    return handle
  }
  const open = ({ document, x, y, width, height }) => {
    open_seq += 1
    const seq = open_seq
    return serialize(async () => {
      if (seq !== open_seq) return null
      if (current !== null) await current._close_now()
      const box = box_of({ x, y, width, height })
      expected = { width, height }
      committed = box
      target = box
      pending = null
      last_moved = null
      moving = false
      document_seq = document_seq_of(document)
      unmatched = 0
      opened_at = now()
      if (typeof native.frame === 'function') {
        // A resident popup re-announces its frame; a fresh open must present it again at the same sequence.
        pipe.reset()
        Promise.resolve().then(() => pipe.warm()).catch(the_error)
      }
      if (seq !== open_seq) return null
      const code = await settle(() => native.open(document, x, y, width, height))
      if (code === null || Number(code) < 0 || seq !== open_seq) return null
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
  const wait = (options = {}) => current === null ? Promise.resolve(false) : current.wait(options)
  return {
    open,
    prefetch,
    fd: event_fd,
    event_fd: event_fd,
    wait,
    get active() {
      return current !== null
    },
  }
}

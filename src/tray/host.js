// host — binds a tray registry to the WebKit popup. It renders the clicked
// provider's menu model, forwards page actions back to the owning provider and
// keeps the popup in step with the new state. Owns no X11 and no native calls.

import { env } from 'rt:io'
import { menu_document, menu_metrics } from './kit.js'
import { create_popup } from './popup.js'
import { mark } from './timing.js'

const DISMISS = '__dismiss'
const MAX_HEIGHT_FRACTION = 0.75
const DEFAULT_WIDTH = 340
const FIELD_KINDS = Object.freeze(['input', 'secret', 'select'])

const the_error = (error) => error
const the_true = () => true
const the_false = () => false
const tracing = env('DOMINUX_BAR_TRACE') === '1'
const trace = (...args) => { if (tracing) console.error('dominux host:', ...args) }
const noop = () => {}
const menu_key = (model) => JSON.stringify(model)

const row_count = (model) =>
  model.sections.reduce(
    (count, section) =>
      count +
      (section.title === '' ? 0 : 1) +
      section.items.reduce((rows, entry) => rows + (FIELD_KINDS.includes(entry.kind) ? 2 : 1), 0),
    0,
  )

export const menu_height = (model, milli = 1000) => {
  const metrics = menu_metrics(milli)
  return (
    metrics.header +
    row_count(model) * metrics.row +
    model.sections.length * metrics.section_pad +
    (model.footer === '' ? 0 : metrics.footer)
  )
}

const output_rect_of = (anchor, screen) => {
  const raw = anchor?.output
  if (raw !== null && raw !== undefined && typeof raw === 'object' && Number(raw.width) > 0) {
    return Object.freeze({
      x: Math.round(Number(raw.x) || 0),
      y: Math.round(Number(raw.y) || 0),
      width: Math.round(Number(raw.width) || 0),
      height: Math.round(Number(raw.height) || Number(anchor.outputHeight) || 0),
    })
  }
  const width = Number(anchor?.outputWidth ?? anchor?.width)
  const has_width = Number.isFinite(width) && width > 0
  if (Number.isFinite(Number(anchor?.x))) {
    return Object.freeze({
      x: Math.round(Number(anchor.x)),
      y: Math.round(Number(anchor?.y) || 0),
      width: has_width ? Math.round(width) : 0,
      height: Math.round(Number(anchor?.outputHeight) || Number(screen?.height) || 0),
    })
  }
  const right = Number(screen?.width) || 0
  if (right > 0) {
    return Object.freeze({
      x: has_width ? Math.round(right - width) : 0,
      y: Math.round(Number(anchor?.y) || 0),
      width: has_width ? Math.round(width) : Math.round(right),
      height: Math.round(Number(anchor?.outputHeight) || Number(screen?.height) || 0),
    })
  }
  if (!has_width) return null
  return Object.freeze({
    x: 0,
    y: Math.round(Number(anchor?.y) || 0),
    width: Math.round(width),
    height: Math.round(Number(anchor?.outputHeight) || Number(screen?.height) || 0),
  })
}

const logical_width_of = (model) => {
  const width = Number(model?.width)
  return Number.isFinite(width) && width > 0 ? width : DEFAULT_WIDTH
}

export const create_host = ({ registry, theme = {}, popup = create_popup(), anchor = { height: 24 }, milli = 1000, screen = null }) => {
  const state = {
    id: null, x: 0, y: 0, width: 0, height: 0, handle: null,
    seq: 0, pending: null, warm: null, key: null, generation: 0, opening: null, refreshing: false,
  }
  let chain = Promise.resolve()
  const metrics = menu_metrics(milli)
  const output = output_rect_of(anchor, screen)
  const screen_width = Number(screen?.width) || 0
  const screen_height = Number(screen?.height) > 0 ? Number(screen.height) : Number(output?.height) || 0
  const screen_limit = screen_height > 0 ? Math.round(screen_height * MAX_HEIGHT_FRACTION) : Infinity
  const origin_y = Number(output?.y ?? anchor?.y) || 0
  const output_height = Number(output?.height ?? anchor?.outputHeight) || 0
  const position = anchor.position === 'bottom' ? 'bottom' : 'top'
  const fit_height = (height) => Math.max(1, Math.min(Math.round(height), screen_limit))
  const window_height = () => (Number.isFinite(screen_limit) ? screen_limit : null)

  const serialize = (task) => {
    const run = chain.then(task, task)
    chain = run.catch(noop)
    return run
  }

  const begin = () => {
    state.generation += 1
    return state.generation
  }

  const stale = (token) => token !== state.generation
  const stale_message = (message) => message.seq !== undefined && Number(message.seq) !== state.seq

  // A page from a menu that has just been replaced can still report its size;
  // the sequence is what stops it from resizing the new menu to the old height.
  const document_of = (model, width) => {
    state.seq += 1
    return menu_document(model, theme, state.seq, width)
  }

  const prefetch = async (document, width, height) => {
    if (typeof popup.prefetch !== 'function') return false
    const done = await Promise.resolve()
      .then(() => popup.prefetch(document, width, height))
      .catch(the_false)
    return done !== false
  }

  const clamp_x = (x, width) => {
    const anchor_x = Math.round(Number(x) || 0)
    if (output === null || !(output.width > 0)) {
      const right = screen_width > 0 ? Math.max(0, Math.round(screen_width - width)) : null
      return right === null ? Math.max(0, anchor_x) : Math.max(0, Math.min(anchor_x, right))
    }
    const low = output.x
    const high = Math.max(low, output.x + output.width - Math.round(width))
    return Math.max(low, Math.min(anchor_x, high))
  }

  const top_of = (y, height) => {
    const bar = Number(anchor.height) || 0
    if (position === 'bottom' && output_height > 0) {
      return Math.round(origin_y + Math.max(0, output_height - bar - height))
    }
    return Math.round(origin_y + Math.max(Number(y) || 0, bar))
  }

  const forget = () => {
    state.id = null
    state.handle = null
    state.pending = null
    state.key = null
    state.x = 0
    state.y = 0
    state.width = 0
    state.height = 0
  }

  const shutdown = async () => {
    const handle = state.handle
    forget()
    if (handle !== null) await handle.close().catch(noop)
  }

  // The last document is rendered hidden again after a close, so the next open
  // of the same menu is a map of an already-accepted frame.
  const close_now = async (token) => {
    const warm = state.warm
    const was_open = state.handle !== null
    await shutdown()
    if (stale(token)) return null
    if (was_open && warm !== null) await prefetch(warm.document, warm.width, warm.height)
    return null
  }

  const close = () => {
    const token = begin()
    return serialize(() => close_now(token))
  }

  // Applied between the GPU upload and the Present request, so the window never
  // changes shape while it still shows the previous document.
  const apply_pending = async () => {
    if (state.pending === null || state.handle === null) return
    const next = state.pending
    state.pending = null
    await state.handle.move(next).catch(noop)
  }

  const show_document = async (document, box, token) => {
    if (state.handle !== null) {
      const written = await state.handle.update(document).catch(the_false)
      if (stale(token)) return null
      if (written) {
        state.pending = box
        return state.handle
      }
    }
    await shutdown()
    if (stale(token)) return null
    await prefetch(document, box.width, box.height)
    if (stale(token)) return null
    const handle = await popup.open({ document, ...box })
    if (handle === null) return null
    if (stale(token)) {
      await handle.close().catch(noop)
      return null
    }
    state.handle = handle
    return handle
  }

  const rerender = async (id, token) => {
    const model = registry.menu(id)
    if (model === null || state.handle === null) {
      await close_now(begin())
      return null
    }
    const width = logical_width_of(model)
    const document = document_of(model, width)
    const written = await state.handle.update(document).catch(the_false)
    if (stale(token)) return null
    if (!written) return null
    state.key = menu_key(model)
    if (state.warm !== null) state.warm = { ...state.warm, id, key: state.key, document }
    return id
  }

  const refresh_of = (id) =>
    typeof registry.refresh_one !== 'function'
      ? null
      : Promise.resolve().then(() => registry.refresh_one(id)).catch(noop)

  const refresh_changed = async (id, token) => {
    if (stale(token) || state.id !== id || state.handle === null) return null
    const model = registry.menu(id)
    if (model === null) return null
    const key = menu_key(model)
    if (key === state.key) return null
    return rerender(id, token)
  }

  const place = async (id, x, y, token) => {
    const model = registry.menu(id)
    if (model === null) {
      await close_now(begin())
      return null
    }
    const refresh = refresh_of(id)
    const logical_width = logical_width_of(model)
    const document = document_of(model, logical_width)
    const width = Math.round(logical_width * metrics.ratio)
    const height = window_height() ?? fit_height(menu_height(model, milli))
    const left = clamp_x(x, width)
    const top = top_of(y, height)
    mark('document', `${id} ${width}x${height}`)
    const shown = await show_document(document, { x: left, y: top, width, height }, token)
    if (shown === null || stale(token)) return null
    state.id = id
    state.x = left
    state.y = top
    state.width = width
    state.height = height
    state.key = menu_key(model)
    state.warm = { id, key: state.key, document, width, height }
    if (refresh !== null) refresh.then(() => serialize(() => refresh_changed(id, token))).catch(noop)
    return state.id
  }

  const open = (id, x, y) => {
    mark('click', String(id))
    const token = begin()
    state.opening = token
    return serialize(async () => {
      try {
        if (stale(token)) return null
        const result = await place(id, x, y, token).catch(the_error)
        return result instanceof Error || stale(token) ? null : result
      } finally {
        if (state.opening === token) state.opening = null
      }
    })
  }

  const act_now = async (message) => {
    if (stale_message(message)) return null
    const id = state.id
    if (id === null) return null
    if (message.action === DISMISS) {
      await close_now(begin())
      return null
    }
    const token = state.generation
    await registry.act(id, String(message.action), message.fields ?? null).catch(the_error)
    if (stale(token) || state.id !== id) return null
    return rerender(id, token)
  }

  const resize_now = async (message) => {
    if (state.handle === null) return null
    if (stale_message(message)) return null
    // The page's size supersedes the model estimate that was queued at open:
    // applying the stale estimate after this would move the window to a size
    // the frame was not laid out for.
    state.pending = null
    // The window keeps the height it was opened at; the page's report only
    // tells the native side that this document has laid out. Geometry is
    // re-sent unchanged so the popup never resizes while it is mapped.
    const moved = await state.handle.move({ x: state.x, y: state.y, width: state.width, height: state.height })
    trace('resize', message.seq, state.seq, state.width, state.height, moved, state.handle.closed)
    return state.id
  }

  const key_now = async (message) => {
    const handle = state.handle
    if (handle === null || typeof handle.eval !== 'function') return null
    const payload = {
      keyval: Math.trunc(Number(message.keyval) || 0),
      state: Math.trunc(Number(message.state) || 0),
      text: String(message.text ?? ''),
    }
    const script = `window.__dominux_key && window.__dominux_key(${JSON.stringify(payload)})`
    const written = await handle.eval(script).catch(the_false)
    return written === false ? null : state.id
  }

  const dispatch = (message) => {
    switch (message.type) {
      case 'action':
        return serialize(() => act_now(message))
      case 'dismiss':
        return serialize(() => (stale_message(message) ? null : close_now(begin())))
      case 'size':
        return serialize(() => resize_now(message))
      case 'key':
        return serialize(() => (stale_message(message) ? null : key_now(message)))
      default:
        return null
    }
  }

  const refresh_live = () => {
    if (state.id === null || state.handle === null || state.refreshing) return
    if (typeof registry.refresh_one !== 'function') return
    if (typeof registry.needs_refresh === 'function') {
      const needed = registry.needs_refresh(state.id)
      if (needed === false || needed instanceof Error) return
    }
    const id = state.id
    const token = state.generation
    state.refreshing = true
    Promise.resolve()
      .then(() => registry.refresh_one(id))
      .catch(noop)
      .then(() => serialize(() => refresh_changed(id, token)))
      .catch(noop)
      .then(() => { state.refreshing = false })
  }

  const poll = async () => {
    const handle = state.handle
    if (handle === null) return null
    const message = await handle.poll().catch(the_error)
    refresh_live()
    if (message === null || message instanceof Error) return null
    await Promise.resolve(dispatch(message)).catch(the_error)
    return message
  }

  if (typeof popup.set_geometry === 'function') popup.set_geometry(apply_pending)

  // Renders one menu while the window is hidden. The bar can call this on
  // hover; on its own it warms the first registered menu and the WebKit view.
  const warm = async (id) => {
    if (state.handle !== null || state.opening !== null) return false
    const model = id === null ? null : registry.menu(id)
    if (id !== null && model === null) return false
    const logical_width = model === null ? DEFAULT_WIDTH : logical_width_of(model)
    const width = Math.round(logical_width * metrics.ratio)
    const height = window_height() ?? fit_height(model === null ? 200 : menu_height(model, milli))
    const key = model === null ? null : menu_key(model)
    const warm_state = state.warm
    if (warm_state !== null && warm_state.id === id && warm_state.key === key &&
        warm_state.width === width && warm_state.height === height) return the_true()
    const empty = '<!doctype html><html><body></body></html>'
    const document = model === null ? empty : menu_document(model, theme, 0, logical_width)
    const done = await prefetch(document, width, height)
    if (id !== null && done) state.warm = { id, key, document, width, height }
    return done
  }

  const warm_first = () => {
    const first = Array.isArray(registry.list) ? registry.list[0] : null
    return warm(first === null || first === undefined ? null : first.id)
  }
  Promise.resolve().then(warm_first).catch(noop)

  return {
    get open_id() {
      return state.id
    },
    get seq() {
      return state.seq
    },
    get has_handle() {
      return state.handle !== null
    },
    open,
    warm,
    poll,
    close,
  }
}

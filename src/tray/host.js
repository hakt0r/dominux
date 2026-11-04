// host — binds a tray registry to the WebKit popup. It renders the clicked
// provider's menu model, forwards page actions back to the owning provider and
// keeps the popup in step with the new state. Owns no X11 and no native calls.

import { env } from 'rt:io'
import { menu_document, menu_metrics } from './kit.js'
import { create_popup } from './popup.js'
import { mark } from './timing.js'

const DISMISS = '__dismiss'
const MAX_HEIGHT_FRACTION = 0.75
const POPUP_WIDTH = 340
const FIELD_KINDS = Object.freeze(['input', 'secret', 'select'])

const the_error = (error) => error
const tracing = env('DOMINUX_BAR_TRACE') === '1'
const trace = (...args) => { if (tracing) console.error('dominux host:', ...args) }
const noop = () => {}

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

export const create_host = ({ registry, theme = {}, popup = create_popup(), anchor = { height: 24 }, milli = 1000, screen = null }) => {
  const state = { id: null, x: 0, y: 0, width: 0, height: 0, handle: null, seq: 0, pending: null, warm: null }
  const metrics = menu_metrics(milli)
  // `screen.width` is the right edge of the panel's output, so a menu is
  // right-aligned to that display; `anchor.y` is the output's origin and
  // `anchor.outputHeight` lets a bottom panel open its menus above itself.
  const screen_width = Number(screen?.width) || Number(anchor.width) || 0
  const screen_limit = Number(screen?.height) > 0 ? Math.round(Number(screen.height) * MAX_HEIGHT_FRACTION) : Infinity
  const origin_y = Number(anchor.y) || 0
  const output_height = Number(anchor.outputHeight) || 0
  const position = anchor.position === 'bottom' ? 'bottom' : 'top'
  const fit_height = (height) => Math.max(1, Math.min(Math.round(height), screen_limit))
  const right_of = (width) => (screen_width > 0 ? Math.max(0, Math.round(screen_width - width)) : 0)
  // One window, one height: the page paints a menu of its own size and leaves
  // the rest transparent, so switching menus never resizes a mapped window and
  // never blanks it while the next snapshot renders. A click below the menu is
  // a click outside it and dismisses.
  const window_height = () => (Number.isFinite(screen_limit) ? screen_limit : null)

  // A page from a menu that has just been replaced can still report its size;
  // the sequence is what stops it from resizing the new menu to the old height.
  const document_of = (model, width) => {
    state.seq += 1
    return menu_document(model, theme, state.seq, width)
  }

  const prefetch = async (document, width, height) => {
    if (typeof popup.prefetch !== 'function') return
    await Promise.resolve().then(() => popup.prefetch(document, width, height)).catch(noop)
  }

  const clamp_x = (x, width) => {
    const left = Math.max(0, Math.round(Number(x) || 0))
    return screen_width > 0 ? right_of(width) : left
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
  const close = async () => {
    const warm = state.warm
    await shutdown()
    if (warm !== null) await prefetch(warm.document, warm.width, warm.height)
  }

  // Applied between the GPU upload and the Present request, so the window never
  // changes shape while it still shows the previous document.
  const apply_pending = async () => {
    if (state.pending === null || state.handle === null) return
    const next = state.pending
    state.pending = null
    await state.handle.move(next).catch(noop)
  }

  const place = async (id, x, y) => {
    if (typeof registry.refresh_one === 'function') await registry.refresh_one(id).catch(noop)
    const model = registry.menu(id)
    if (model === null) {
      await close()
      return null
    }
    const document = document_of(model, POPUP_WIDTH)
    const width = Math.round(POPUP_WIDTH * metrics.ratio)
    const height = window_height() ?? fit_height(menu_height(model, milli))
    const left = clamp_x(x, width)
    const top = top_of(y, height)
    mark('document', `${id} ${width}x${height}`)
    // A resident window reloads in place: it keeps showing the previous menu
    // until the new snapshot is ready, so switching never unmaps anything.
    const written = state.handle === null ? false : await state.handle.update(document)
    if (written) {
      state.pending = { x: left, y: top, width, height }
    } else {
      await shutdown()
      await prefetch(document, width, height)
      const handle = await popup.open({ document, x: left, y: top, width, height })
      if (handle === null) return null
      state.handle = handle
    }
    state.id = id
    state.x = left
    state.y = top
    state.width = width
    state.height = height
    state.warm = { document, width, height }
    return state.id
  }

  const open = async (id, x, y) => {
    mark('click', String(id))
    const result = await place(id, x, y).catch(the_error)
    return result instanceof Error ? null : result
  }

  const rerender = async (id) => {
    const model = registry.menu(id)
    if (model === null || state.handle === null) {
      await close()
      return null
    }
    const document = document_of(model, POPUP_WIDTH)
    const written = await state.handle.update(document)
    return written ? id : null
  }

  const act = async (action, fields = null) => {
    const id = state.id
    if (id === null) return null
    await registry.act(id, String(action), fields).catch(the_error)
    return rerender(id)
  }

  const resize = async (message) => {
    if (state.handle === null) return null
    if (message.seq !== undefined && Number(message.seq) !== state.seq) return null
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

  const dispatch = (message) => {
    switch (message.type) {
      case 'action':
        return message.action === DISMISS ? close() : act(message.action, message.fields)
      case 'dismiss':
        return close()
      case 'size':
        return resize(message)
      default:
        return null
    }
  }

  const poll = async () => {
    if (state.handle === null) return null
    const message = await state.handle.poll().catch(the_error)
    if (message === null || message instanceof Error) return null
    await Promise.resolve(dispatch(message)).catch(the_error)
    return message
  }

  if (typeof popup.set_geometry === 'function') popup.set_geometry(apply_pending)

  // Renders one menu while the window is hidden. The bar can call this on
  // hover; on its own it warms the first registered menu and the WebKit view.
  const warm = async (id) => {
    const model = id === null ? null : registry.menu(id)
    if (id !== null && model === null) return false
    const width = Math.round(POPUP_WIDTH * metrics.ratio)
    const height = window_height() ?? fit_height(model === null ? 200 : menu_height(model, milli))
    const empty = '<!doctype html><html><body></body></html>'
    const document = model === null ? empty : menu_document(model, theme, 0, POPUP_WIDTH)
    return prefetch(document, width, height)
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

import { env } from 'rt:io'
import { as_false, as_true, noop, the_error } from '../async.js'
import { menu_document, menu_metrics, menu_window_width } from './kit.js'
import { FIELD_KINDS } from './provider.js'
import { create_popup } from './popup.js'
import { mark } from './timing.js'
const DISMISS = '__dismiss'
const MAX_HEIGHT_FRACTION = 0.75
const DEFAULT_WIDTH = 340
const WARM_REFRESH_MS = 1000, WARMED_LIMIT = 16
const tracing = env('DOMINUX_BAR_TRACE') === '1'
const trace = (...args) => {
  if (tracing) console.error('dominux host:', ...args)
}
const menu_key = (model) => JSON.stringify(model)
const row_count = (model) =>
  model.sections.reduce(
    (count, section) =>
      count + (section.title === '' ? 0 : 1) +
      section.items.reduce((rows, entry) => rows + (FIELD_KINDS.includes(entry.kind) ? 2 : 1), 0),
    0,
  )
export const menu_height = (model, milli = 1000) => {
  const metrics = menu_metrics(milli)
  return metrics.gutter_top + metrics.header + row_count(model) * metrics.row +
    model.sections.length * metrics.section_pad + metrics.gutter_bottom
}
const output_rect_of = (anchor, screen) => {
  const raw = anchor?.output
  const height = Math.round(Number(anchor?.outputHeight) || Number(screen?.height) || 0)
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
      height,
    })
  }
  const right = Number(screen?.width) || 0
  if (right > 0) {
    return Object.freeze({
      x: has_width ? Math.round(right - width) : 0,
      y: Math.round(Number(anchor?.y) || 0),
      width: has_width ? Math.round(width) : Math.round(right),
      height,
    })
  }
  if (!has_width) return null
  return Object.freeze({ x: 0, y: Math.round(Number(anchor?.y) || 0), width: Math.round(width), height })
}
const logical_width_of = (model) => {
  const width = Number(model?.width)
  return Number.isFinite(width) && width > 0 ? width : DEFAULT_WIDTH
}
export const create_host = (
  {
    registry,
    theme = {},
    popup = create_popup(),
    anchor = { height: 24 },
    milli = 1000,
    screen = null,
    now = Date.now,
  },
) => {
  const state = {
    id: null,
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    handle: null,
    seq: 0,
    key: null,
    generation: 0,
    opening: null,
    refreshing: false,
  }
  let chain = Promise.resolve()
  const warmed = new Map()
  const keep_warmed = (id, record) => {
    warmed.delete(id)
    warmed.set(id, record)
    while (warmed.size > WARMED_LIMIT) warmed.delete(warmed.keys().next().value)
    return record
  }
  let warming = null
  let last_warm_check = now()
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
  const box_for = (model) => {
    const logical_width = logical_width_of(model)
    const width = menu_window_width(logical_width, milli)
    return { logical_width, width, height: window_height() ?? fit_height(menu_height(model, milli)) }
  }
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
  // A page from a replaced menu can still report its size; the sequence keeps it from resizing the new menu.
  const document_of = (model, width) => {
    state.seq += 1
    return menu_document(model, theme, state.seq, width, { bottom: position === 'bottom' })
  }
  const prefetch = async (document, width, height) => {
    if (typeof popup.prefetch !== 'function') return false
    const done = await Promise.resolve().then(() => popup.prefetch(document, width, height)).catch(as_false)
    return done !== false
  }
  const bounds_of = () => {
    if (output !== null && output.width > 0) return { left: output.x, right: output.x + output.width }
    if (screen_width > 0) return { left: 0, right: screen_width }
    return null
  }
  const clamp_x = (x, width) => {
    const panel_x = Math.round(Number(x) || 0)
    const window_x = panel_x - metrics.gutter_x
    const bounds = bounds_of()
    if (bounds === null) return Math.max(0, window_x)
    const low = bounds.left + metrics.edge
    const high = Math.max(low, bounds.right - metrics.edge - Math.round(width))
    return Math.max(low, Math.min(window_x, high))
  }
  const top_of = (y, height) => {
    const bar = Number(anchor.height) || 0
    if (position === 'bottom' && output_height > 0) {
      return Math.round(origin_y + Math.max(0, output_height - bar - height))
    }
    return Math.round(origin_y + Math.max(Number(y) || 0, bar))
  }
  const forget = () => {
    Object.assign(state, { id: null, handle: null, key: null, x: 0, y: 0, width: 0, height: 0 })
  }
  const shutdown = async () => {
    const handle = state.handle
    forget()
    if (handle !== null) await handle.close().catch(noop)
  }
  // The last document is rendered hidden again after a close so the next open maps an accepted frame.
  const close_now = async (token) => {
    const held = state.id === null ? undefined : warmed.get(state.id)
    const was_open = state.handle !== null
    await shutdown()
    if (stale(token)) return null
    if (was_open && held !== undefined) await prefetch(held.document, held.width, held.height)
    return null
  }
  const close = () => {
    const token = begin()
    return serialize(() => close_now(token))
  }
  const show_document = async (document, box, token, warmed_document) => {
    if (state.handle !== null) {
      const moved = await state.handle.move(box).catch(as_false)
      if (stale(token)) return null
      if (moved) {
        const written = await state.handle.update(document).catch(as_false)
        if (stale(token)) return null
        if (written) return state.handle
      }
    }
    await shutdown()
    if (stale(token)) return null
    if (!warmed_document) await prefetch(document, box.width, box.height)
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
    const built = Date.now(), model = registry.menu(id)
    if (model === null || state.handle === null) {
      await close_now(begin())
      return null
    }
    mark('model', `${id} ${Date.now() - built}ms`)
    const width = logical_width_of(model)
    const document = document_of(model, width)
    const written = await state.handle.update(document).catch(as_false)
    if (stale(token) || !written) return null
    state.key = menu_key(model)
    keep_warmed(id, { id, key: state.key, document, width: state.width, height: state.height })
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
    if (menu_key(model) === state.key) return null
    return rerender(id, token)
  }
  const place = async (id, x, y, token) => {
    const built = Date.now(), model = registry.menu(id)
    if (model === null) {
      await close_now(begin())
      return null
    }
    mark('model', `${id} ${Date.now() - built}ms`)
    const refresh = refresh_of(id)
    const { logical_width, width, height } = box_for(model)
    const document = document_of(model, logical_width)
    const left = clamp_x(x, width)
    const top = top_of(y, height)
    const key = menu_key(model)
    const held = warmed.get(id)
    const warm_hit = held !== undefined && held.key === key && held.width === width && held.height === height
    mark('document', `${id} ${width}x${height}`)
    const shown = await show_document(document, { x: left, y: top, width, height }, token, warm_hit)
    if (shown === null || stale(token)) return null
    state.id = id
    state.x = left
    state.y = top
    state.width = width
    state.height = height
    state.key = key
    keep_warmed(id, { id, key, document, width, height })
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
    const token = state.generation, action = String(message.action)
    const started = Date.now()
    mark('action', `${id} ${action}`)
    await registry.act(id, action, message.fields ?? null).catch(the_error)
    mark('action-done', `${id} ${action} ${Date.now() - started}ms`)
    if (stale(token) || state.id !== id) return null
    return rerender(id, token)
  }
  const resize_now = async (message) => {
    if (state.handle === null || stale_message(message)) return null
    // The page's size supersedes the model estimate queued at open; geometry is
    // re-sent unchanged so the popup never resizes while mapped.
    const moved = await state.handle.move({ x: state.x, y: state.y, width: state.width, height: state.height })
    trace('resize', message.seq, state.seq, state.width, state.height, moved, state.handle.closed)
    return state.id
  }
  const key_now = async (message) => {
    const handle = state.handle
    if (handle === null || typeof handle.eval !== 'function') return null
    const script = `window.__dominux_key && window.__dominux_key(${
      JSON.stringify({
        keyval: Math.trunc(Number(message.keyval) || 0),
        state: Math.trunc(Number(message.state) || 0),
        text: String(message.text ?? ''),
      })
    })`
    const written = await handle.eval(script).catch(as_false)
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
    const id = state.id
    const token = state.generation
    const can_refresh = typeof registry.refresh_one === 'function'
    const needed = typeof registry.needs_refresh === 'function'
      ? registry.needs_refresh(id)
      : can_refresh
    if (needed instanceof Error) return
    state.refreshing = true
    const refreshed = needed === true && can_refresh
      ? Promise.resolve().then(() => registry.refresh_one(id)).catch(noop)
      : Promise.resolve(false)
    refreshed.then(() => serialize(() => refresh_changed(id, token))).catch(noop).then(() => {
      state.refreshing = false
    })
  }
  const poll = async () => {
    const handle = state.handle
    if (handle === null) {
      if (state.opening === null && warmed.size > 0 && now() - last_warm_check >= WARM_REFRESH_MS) refresh_warmed()
      return null
    }
    const message = await handle.poll().catch(the_error)
    refresh_live()
    if (message === null || message instanceof Error) return null
    await Promise.resolve(dispatch(message)).catch(the_error)
    return message
  }
  const warm = async (id) => {
    if (state.handle !== null || state.opening !== null) return false
    const model = registry.menu(id)
    if (model === null) return false
    const { logical_width, width, height } = box_for(model)
    const key = menu_key(model)
    const held = warmed.get(id)
    if (held !== undefined && held.key === key && held.width === width && held.height === height) return as_true()
    const document = menu_document(model, theme, 0, logical_width, { bottom: position === 'bottom' })
    const record = keep_warmed(id, { id, key, document, width, height })
    const done = await prefetch(document, width, height)
    if (!done && warmed.get(id) === record) warmed.delete(id)
    return done
  }
  const refresh_warmed = () => {
    if (warming !== null) return warming
    const ids = [...warmed.keys()]
    if (ids.length === 0) return Promise.resolve(true)
    const run = (async () => {
      for (const id of ids) {
        if (state.handle !== null || state.opening !== null) {
          last_warm_check = Number.NEGATIVE_INFINITY
          return true
        }
        await warm(id).catch(as_false)
      }
      last_warm_check = now()
      return true
    })()
    warming = run
    run.then(() => { if (warming === run) warming = null }, noop)
    return run
  }
  const registry_changed = () => {
    if (state.handle === null && state.opening === null) {
      if (warmed.size > 0) refresh_warmed()
      return null
    }
    last_warm_check = Number.NEGATIVE_INFINITY
    if (state.handle === null || state.id === null) return null
    const id = state.id
    const token = state.generation
    serialize(() => refresh_changed(id, token)).catch(noop)
    return null
  }
  if (typeof registry.on_change === 'function') registry.on_change(registry_changed)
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

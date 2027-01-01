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
const POLL_BATCH = 32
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
    target: null,
    target_token: 0,
    size_key: null,
    rendered: 0,
  }
  let chain = Promise.resolve()
  const scroll_by_menu = new Map()
  const seen_actions = new Set()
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
    seen_actions.clear()
    return state.generation
  }
  const stale = (token) => token !== state.generation
  const stale_message = (message) => message.seq !== undefined && Number(message.seq) !== state.seq
  const message_menu = (message) =>
    message.menu === undefined || message.menu === null || message.menu === '' ? null : String(message.menu)
  const from_current_menu = (message) => {
    if (state.id === null || state.handle === null) return false
    if (state.target !== null && state.target !== state.id) return false
    const menu = message_menu(message)
    return menu === null || menu === state.id
  }
  const remember_action = (action_id) => {
    if (action_id === '') return true
    if (seen_actions.has(action_id)) return false
    seen_actions.add(action_id)
    if (seen_actions.size > 512) seen_actions.delete(seen_actions.values().next().value)
    return true
  }
  const document_options = (id) => {
    const key = id === null || id === undefined ? '' : String(id)
    const scroll = scroll_by_menu.get(key)
    return {
      bottom: position === 'bottom',
      id: key,
      scroll_top: Math.max(0, Math.round(Number(scroll?.top) || 0)),
    }
  }
  // A page from a replaced menu can still report its size; the sequence keeps it from resizing the new menu.
  const document_of = (model, width, id = state.id) => {
    state.seq += 1
    return menu_document(model, theme, state.seq, width, document_options(id))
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
    Object.assign(state, { id: null, handle: null, key: null, x: 0, y: 0, width: 0, height: 0, size_key: null })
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
    state.target = null
    state.target_token = 0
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
    if (stale(token) || state.handle === null) return null
    const built = Date.now(), model = registry.menu(id)
    if (model === null || state.handle === null) {
      await close_now(begin())
      return null
    }
    mark('model', `${id} ${Date.now() - built}ms`)
    const key = menu_key(model)
    if (key === state.key) return id
    const width = logical_width_of(model)
    const document = document_of(model, width, id)
    const written = await state.handle.update(document).catch(as_false)
    if (stale(token) || !written) return null
    state.key = key
    state.size_key = null
    state.rendered += 1
    keep_warmed(id, { id, key, document, width: state.width, height: state.height })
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
  let refresh_pending = null
  let refresh_running = false
  const schedule_refresh = (id, token) => {
    if (stale(token)) return
    refresh_pending = { id, token }
    if (refresh_running) return
    refresh_running = true
    serialize(async () => {
      try {
        while (refresh_pending !== null) {
          const next = refresh_pending
          refresh_pending = null
          await Promise.resolve().then(() => refresh_changed(next.id, next.token)).catch(noop)
        }
      } finally {
        refresh_running = false
      }
    }).catch(noop)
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
    const document = document_of(model, logical_width, id)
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
    state.size_key = null
    state.rendered += 1
    keep_warmed(id, { id, key, document, width, height })
    if (refresh !== null) refresh.then(() => schedule_refresh(id, token)).catch(noop)
    return state.id
  }
  const open = (id, x, y) => {
    mark('click', String(id))
    const token = begin()
    state.opening = token
    state.target = String(id)
    state.target_token = token
    return serialize(async () => {
      try {
        if (stale(token)) return null
        const result = await place(id, x, y, token).catch(the_error)
        return result instanceof Error || stale(token) ? null : result
      } finally {
        if (state.opening === token) state.opening = null
        if (state.target_token === token) {
          state.target = null
          state.target_token = 0
        }
      }
    })
  }
  const track_act = (id, action, fields) => {
    try {
      if (typeof registry.act_tracked === 'function') {
        const tracked = registry.act_tracked(id, action, fields)
        if (tracked !== null && typeof tracked === 'object' && 'accepted' in tracked) {
          return {
            accepted: tracked.accepted !== false,
            done: tracked.done !== null && typeof tracked.done === 'object' && typeof tracked.done.then === 'function'
              ? tracked.done
              : Promise.resolve(tracked.accepted !== false),
          }
        }
        if (tracked !== null && typeof tracked === 'object' && typeof tracked.then === 'function') {
          return { accepted: true, done: Promise.resolve(tracked) }
        }
        return { accepted: tracked !== false, done: Promise.resolve(tracked !== false) }
      }
      const outcome = registry.act(id, action, fields)
      if (outcome !== null && typeof outcome === 'object' && typeof outcome.then === 'function') {
        return { accepted: true, done: Promise.resolve(outcome) }
      }
      return { accepted: outcome !== false, done: Promise.resolve(outcome !== false) }
    } catch (error) {
      return { accepted: false, done: Promise.resolve(false) }
    }
  }
  const clear_client_pending = async (action_id, ok) => {
    const handle = state.handle
    if (action_id === '' || handle === null || typeof handle.eval !== 'function') return
    const script = `window.__dominux_action_done && window.__dominux_action_done(${
      JSON.stringify(String(action_id))
    },${ok ? 'true' : 'false'})`
    await handle.eval(script).catch(as_false)
  }
  const complete_action = (id, token, action_id, ok, render_base) => {
    if (stale(token) || state.id !== id) return null
    if (state.target !== null && state.target !== state.id) return null
    return serialize(async () => {
      if (stale(token) || state.id !== id || state.handle === null) return null
      await clear_client_pending(action_id, ok)
      if (stale(token) || state.id !== id || state.handle === null) return null
      // An announcement or refresh that already rendered during this action
      // makes completion a no-op unless the settlement model differs again.
      if (state.rendered !== render_base) return refresh_changed(id, token).catch(noop)
      return rerender(id, token).catch(noop)
    }).catch(noop)
  }
  const start_action = (message, id, token, action_id) => {
    const action = String(message.action)
    const started = Date.now()
    mark('action', `${id} ${action}`)
    const render_base = state.rendered
    const tracked = track_act(id, action, message.fields ?? null)
    if (tracked.accepted === false) {
      serialize(() => clear_client_pending(action_id, false)).catch(noop)
      return
    }
    Promise.resolve(tracked.done).then((result) => {
      const ok = result !== false && !(result instanceof Error)
      mark('action-done', `${id} ${action} ${Date.now() - started}ms`)
      return complete_action(id, token, action_id, ok, render_base)
    }).catch(noop)
  }
  const handle_scroll = (message) => {
    const id = message_menu(message) ?? state.id
    if (id === null) return
    const top = Math.max(0, Number(message.top) || 0)
    const max = Math.max(0, Number(message.max) || 0)
    scroll_by_menu.set(String(id), { top, max })
  }
  const resize_now = async (message) => {
    if (state.handle === null || stale_message(message)) return null
    // The page's size supersedes the model estimate queued at open; geometry is
    // re-sent unchanged so the popup never resizes while mapped. Repeated
    // reports for the same document and box are a no-op.
    const key = `${state.seq}:${state.x}:${state.y}:${state.width}:${state.height}`
    if (state.size_key === key) return state.id
    state.size_key = key
    const moved = await state.handle.move({ x: state.x, y: state.y, width: state.width, height: state.height })
    trace('resize', message.seq, state.seq, state.width, state.height, moved, state.handle.closed)
    if (moved === false) state.size_key = null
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
  const dismiss_now = () => {
    const token = begin()
    state.target = null
    state.target_token = 0
    return serialize(() => close_now(token))
  }
  const dispatch = (message) => {
    switch (message.type) {
      case 'action': {
        if (!from_current_menu(message)) return null
        const action_id = message.action_id === undefined || message.action_id === null
          ? ''
          : String(message.action_id)
        if (!remember_action(action_id)) return null
        if (String(message.action) === DISMISS) return dismiss_now()
        const id = state.id
        if (id === null || state.handle === null) return null
        start_action(message, id, state.generation, action_id)
        return null
      }
      case 'dismiss':
        return from_current_menu(message) ? dismiss_now() : null
      case 'size':
        return serialize(() => resize_now(message))
      case 'key':
        return from_current_menu(message) ? serialize(() => key_now(message)) : null
      case 'scroll':
        if (from_current_menu(message)) handle_scroll(message)
        return null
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
    if (needed instanceof Error || needed !== true || !can_refresh) return
    state.refreshing = true
    Promise.resolve().then(() => registry.refresh_one(id)).catch(noop)
      .then(() => serialize(() => refresh_changed(id, token))).catch(noop)
      .then(() => {
        state.refreshing = false
      })
  }
  const fd = async () => {
    const handle = state.handle
    const reader = handle !== null && typeof handle.fd === 'function'
      ? handle.fd
      : typeof popup.fd === 'function'
      ? popup.fd
      : null
    if (reader === null) return -1
    const value = await Promise.resolve().then(() => reader()).catch(the_error)
    return value instanceof Error || !Number.isInteger(Number(value)) ? -1 : Number(value)
  }
  const wait = (options = {}) =>
    state.handle !== null && typeof state.handle.wait === 'function'
      ? state.handle.wait(options)
      : Promise.resolve(false)
  const poll = async () => {
    if (state.handle === null) {
      if (state.opening === null && warmed.size > 0 && now() - last_warm_check >= WARM_REFRESH_MS) refresh_warmed()
      return null
    }
    const batch = []
    for (let index = 0; index < POLL_BATCH; index += 1) {
      const handle = state.handle
      if (handle === null) break
      const message = await handle.poll().catch(the_error)
      if (message === null || message instanceof Error) break
      batch.push(message)
      if (message.type === 'dismiss' || (message.type === 'action' && String(message.action) === DISMISS)) break
    }
    let last = null
    for (const message of batch) {
      if (state.handle === null) break
      const dispatched = dispatch(message)
      if (dispatched !== null && dispatched !== undefined) await Promise.resolve(dispatched).catch(the_error)
      last = message
    }
    if (state.handle !== null) refresh_live()
    return last
  }
  const warm = async (id) => {
    if (state.handle !== null || state.opening !== null) return false
    const model = registry.menu(id)
    if (model === null) return false
    const { logical_width, width, height } = box_for(model)
    const key = menu_key(model)
    const held = warmed.get(id)
    if (held !== undefined && held.key === key && held.width === width && held.height === height) return as_true()
    const document = menu_document(model, theme, 0, logical_width, document_options(id))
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
    schedule_refresh(id, token)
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
    get busy() {
      return state.opening !== null || state.target !== null || state.id !== null || state.handle !== null
    },
    open,
    warm,
    poll,
    wait,
    fd,
    event_fd: fd,
    close,
  }
}

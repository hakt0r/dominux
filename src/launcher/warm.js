import { key_event } from './keys.js'
import { noop, the_null } from '../async.js'
const VISIBLE_POLL_MS = 1, VISIBLE_WAIT_MS = 8, HIDDEN_WAIT_MS = 16, VIEW_ROW_LIMIT = 48
const RESCAN_MS = 5 * 60 * 1000, RESCALE_MS = 500, TOGGLE_DEBOUNCE_MS = 80

export const run_warm = async (options = {}) => {
  const {
    command,
    control,
    perform,
    save,
    refresh = null,
    reindex = refresh,
    browse = null,
    rebuild = null,
    visible = false,
    prewarm = false,
    one_shot = false,
    refresh_now = false,
    now = Date.now,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    should_stop = () => false,
    trace = () => {},
  } = options
  let surface = options.surface, painter = options.painter, hotkey = options.hotkey === true
  let current = command, shown = false, open = true, scanned = now(), rescaled = now(), refreshing = false
  let dirty = false, prepared = null
  let last_toggle = Number.NEGATIVE_INFINITY, x_ready = typeof surface.wait !== 'function'
  const view_frame = () => painter.paint(current.view({ row_limit: VIEW_ROW_LIMIT }))
  const paint = (options) => surface.present(view_frame(), options)
  const idle = (ms) => (typeof surface.wait === 'function' ? surface.wait(ms) : sleep(ms))
  const adopt = (next) => {
    if (next === null) return
    current = next
    prepared = null
    dirty = true
  }
  const settle = () => {
    refreshing = false
  }
  const refresh_in_background = (job = refresh) => {
    if (job === null || refreshing) return
    refreshing = true
    Promise.resolve().then(job).then(adopt).then(settle, settle)
  }
  const scale_due = () => rebuild !== null && now() - rescaled > RESCALE_MS
  const swap = async () => {
    rescaled = now()
    if (rebuild === null) return false
    const next = await rebuild().catch(the_null)
    if (next === null) return false
    const previous = surface
    surface = next.surface
    painter = next.painter
    prepared = null
    if (typeof next.hotkey === 'boolean') hotkey = next.hotkey
    await previous.close().catch(noop)
    return true
  }
  const prepaint = async () => {
    current.reset()
    prepared = view_frame()
    await Promise.resolve().then(() => surface.present(prepared)).catch(the_null)
  }
  const show = async () => {
    shown = false
    if (typeof trace.reset === 'function') trace.reset()
    if (scale_due()) await swap()
    current.reset()
    const frame = prepared ?? view_frame()
    prepared = null
    dirty = false
    trace('painted')
    const presented = await surface.present(frame, { map: true })
    trace('presented')
    if (presented === false) return false
    const grabbed = await Promise.resolve().then(() => surface.grab()).catch(the_null)
    trace('grabbed')
    if (grabbed !== true) {
      await Promise.resolve().then(() => surface.ungrab()).catch(noop)
      await Promise.resolve().then(() => surface.unmap()).catch(noop)
      return false
    }
    shown = true
    trace('mapped')
    return true
  }
  const hide = async () => {
    shown = false
    await Promise.resolve().then(() => surface.ungrab()).catch(noop)
    await Promise.resolve().then(() => surface.unmap()).catch(noop)
    if (one_shot) open = false
  }
  const browse_effect = async (effect) => {
    if (browse === null) return false
    const scoped = await Promise.resolve().then(() => browse(effect)).catch(the_null)
    return scoped === null ? false : current.enter_scope(scoped)
  }
  const allow_toggle = () => {
    const at = now()
    if (at - last_toggle < TOGGLE_DEBOUNCE_MS) return false
    last_toggle = at
    return true
  }
  const hotkey_events = async () => {
    const messages = await surface.pump()
    if (messages.length === 0) return false
    let toggled = false
    for (const message of messages) {
      if (message.type !== 'key') continue
      const event = key_event(message)
      if (event?.type === 'toggle' && allow_toggle()) toggled = true
    }
    if (!toggled) return false
    if (shown) await hide()
    else await show()
    return true
  }
  const apply = async (event) => {
    if (event.type === 'toggle' && !allow_toggle()) return { changed: false, keep: true }
    const outcome = current.key(event)
    if (outcome.effect === null) return { changed: outcome.changed, keep: true }
    if (outcome.effect.type === 'browse') return { changed: await browse_effect(outcome.effect), keep: true }
    await hide()
    if (outcome.effect.type === 'run') {
      await save()
      await perform(outcome.effect)
      return { changed: false, keep: true }
    }
    return { changed: false, keep: outcome.effect.type === 'close' }
  }
  const request = async () => {
    const verb = await control.read()
    if (verb === null) return true
    if (verb === 'quit') return false
    if (verb === 'show') {
      if (!shown) await show()
      return true
    }
    if (verb === 'hide') {
      if (shown) await hide()
      return true
    }
    if (verb === 'reindex') {
      trace('reindex')
      refresh_in_background(reindex)
      return true
    }
    if (shown) await hide()
    else await show()
    return true
  }
  const keys = async () => {
    const messages = await surface.pump()
    if (messages.length === 0) return 0
    let changed = false
    for (const message of messages) {
      if (message.type === 'key') {
        const event = key_event(message)
        if (event !== null) {
          const outcome = await apply(event)
          if (!outcome.keep) {
            open = false
            return messages.length
          }
          changed = changed || outcome.changed
        }
      } else if (message.type === 12 || message.type === 0) changed = true
      if (!shown) return messages.length
    }
    if (changed) await paint()
    return messages.length
  }
  if (prewarm && !visible) await prepaint()
  if (refresh_now) refresh_in_background()
  if (visible && (await show()) !== true && one_shot) open = false
  while (open && !should_stop()) {
    if (!(await request()) || !surface.alive()) break
    if (shown && dirty) {
      dirty = false
      await paint()
    }
    const can_pump = typeof surface.wait !== 'function' || x_ready
    x_ready = false
    if (shown) {
      if ((await keys()) > 0) continue
    } else if (hotkey && can_pump && await hotkey_events()) continue
    const changed = shown
      ? await (typeof surface.wait === 'function' ? surface.wait(VISIBLE_WAIT_MS) : sleep(VISIBLE_POLL_MS))
      : await idle(HIDDEN_WAIT_MS)
    if (changed === true) {
      x_ready = true
      continue
    }
    if (!shown && scale_due()) await swap()
    if (!shown && now() - scanned > RESCAN_MS) {
      scanned = now()
      refresh_in_background()
    }
  }
  if (shown) await hide()
  await surface.close()
  return true
}

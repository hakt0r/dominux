// warm — the launcher as a resident process. The X connection, the window, the
// fonts and the catalog stay live; a keystroke on $mod+d only maps a window
// whose frame is already painted, so the wait is one round trip, not a scan.

import { key_event } from './keys.js'

const VISIBLE_POLL_MS = 1
const VISIBLE_WAIT_MS = 8
const HIDDEN_POLL_MS = 8
const VIEW_ROW_LIMIT = 48
const RESCAN_MS = 5 * 60 * 1000
const RESCALE_MS = 500
const the_null = () => null
const the_noop = () => {}

export const run_warm = async ({
  command,
  surface,
  painter,
  control,
  perform,
  save,
  refresh = null,
  reindex = refresh,
  browse = null,
  rebuild = null,
  visible = false,
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  should_stop = () => false,
  trace = () => {},
} = {}) => {
  let current = command
  let shown = false
  let open = true
  let scanned = now()
  let rescaled = 0
  let refreshing = false
  let dirty = false

  const paint = (options) => surface.present(painter.paint(current.view({ row_limit: VIEW_ROW_LIMIT })), options)
  const pause = (ms) => (typeof surface.wait === 'function' ? surface.wait(ms) : sleep(ms))

  const adopt = (next) => {
    if (next === null) return
    current = next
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

  const swap = async () => {
    if (rebuild === null) return false
    const next = await rebuild().catch(the_null)
    if (next === null) return false
    const previous = surface
    surface = next.surface
    painter = next.painter
    await previous.close().catch(the_noop)
    return true
  }

  const show = async () => {
    if (typeof trace.reset === 'function') trace.reset()
    await swap()
    current.reset()
    dirty = false
    const frame = painter.paint(current.view({ row_limit: VIEW_ROW_LIMIT }))
    trace('painted')
    const presented = await surface.present(frame, { map: true })
    trace('presented')
    if (presented === false) return false
    await surface.grab()
    trace('grabbed')
    shown = true
    trace('mapped')
    return true
  }

  const hide = async () => {
    shown = false
    await surface.ungrab()
    await surface.unmap()
  }

  const browse_effect = async (effect) => {
    if (browse === null) return false
    const scoped = await Promise.resolve().then(() => browse(effect)).catch(the_null)
    return scoped === null ? false : current.enter_scope(scoped)
  }

  const apply = async (event) => {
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
      } else if (message.type === 12 || message.type === 0) {
        changed = true
      }
      if (!shown) return messages.length
    }
    if (changed) await paint()
    return messages.length
  }

  if (visible) await show()
  while (open && !should_stop()) {
    if (!(await request())) break
    if (!surface.alive()) break
    if (shown && dirty) {
      dirty = false
      await paint()
    }
    const handled = shown ? await keys() : 0
    if (handled > 0) continue
    const blocking = typeof surface.wait === 'function'
    await pause(shown ? (blocking ? VISIBLE_WAIT_MS : VISIBLE_POLL_MS) : HIDDEN_POLL_MS)
    if (rebuild !== null && !shown && now() - rescaled > RESCALE_MS) {
      rescaled = now()
      await swap()
    }
    if (!shown && now() - scanned > RESCAN_MS) {
      scanned = now()
      refresh_in_background()
    }
  }
  await surface.close()
  return true
}

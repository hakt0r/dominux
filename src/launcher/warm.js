// warm — the launcher as a resident process. The X connection, the window, the
// fonts and the catalog stay live; a keystroke on $mod+d only maps a window
// whose frame is already painted, so the wait is one round trip, not a scan.

import { key_event } from './keys.js'

const VISIBLE_POLL_MS = 1
const HIDDEN_POLL_MS = 8
const RESCAN_MS = 5 * 60 * 1000

export const run_warm = async ({
  command,
  surface,
  painter,
  control,
  perform,
  save,
  refresh = null,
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

  const paint = (options) => surface.present(painter.paint(current.view()), options)

  const show = async () => {
    if (typeof trace.reset === 'function') trace.reset()
    current.reset()
    const frame = painter.paint(current.view())
    trace('painted')
    await surface.present(frame, { map: true })
    trace('presented')
    await surface.grab()
    trace('grabbed')
    shown = true
    trace('mapped')
  }

  const hide = async () => {
    shown = false
    await surface.ungrab()
    await surface.unmap()
  }

  const rescan = async () => {
    const next = await refresh()
    if (next !== null) current = next
    if (shown) await paint()
  }

  const apply = async (event) => {
    const outcome = current.key(event)
    if (outcome.effect === null) {
      if (outcome.changed) await paint()
      return true
    }
    await hide()
    if (outcome.effect.type === 'run') {
      await save()
      await perform(outcome.effect)
      return true
    }
    return outcome.effect.type === 'close'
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
    if (shown) await hide()
    else await show()
    return true
  }

  const keys = async () => {
    const messages = await surface.pump()
    if (messages.length === 0) return 0
    for (const message of messages) {
      if (message.type === 'key') {
        const event = key_event(message)
        if (event !== null && !(await apply(event))) {
          open = false
          return messages.length
        }
      } else if (message.type === 12 || message.type === 0) {
        await paint()
      }
      if (!shown) return messages.length
    }
    return messages.length
  }

  if (visible) await show()
  while (open && !should_stop()) {
    if (!(await request())) break
    if (!surface.alive()) break
    const handled = shown ? await keys() : 0
    if (handled > 0) continue
    await sleep(shown ? VISIBLE_POLL_MS : HIDDEN_POLL_MS)
    if (refresh !== null && !shown && now() - scanned > RESCAN_MS) {
      scanned = now()
      await rescan()
    }
  }
  await surface.close()
  return true
}

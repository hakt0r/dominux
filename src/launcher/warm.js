import { key_event } from './keys.js'
import { create_object } from './model.js'
import { sleep as default_sleep } from '../tray/sleep.js'
import { noop, the_null } from '../async.js'
const VIEW_ROW_LIMIT = 48
const RESCAN_MS = 5 * 60 * 1000, RESCALE_MS = 500, TOGGLE_DEBOUNCE_MS = 80
const CONTROL_IDLE_MS = 0x7fffffff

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
    configure = null,
    operate = null,
    subscribe = null,
    settings_on_show = false,
    now = Date.now,
    sleep = default_sleep,
    should_stop = () => false,
    trace = () => {},
  } = options
  let surface = options.surface, painter = options.painter, hotkey = options.hotkey === true
  let current = command, shown = false, open = true, scanned = now(), rescaled = now(), refreshing = false
  let dirty = false, prepared = null
  let last_toggle = Number.NEGATIVE_INFINITY, x_ready = typeof surface.wait !== 'function'
  let control_slot = null, wait_abort = null, wait_wake = null
  const view_frame = () => painter.paint(current.view({ row_limit: VIEW_ROW_LIMIT }))
  const paint = (options) => surface.present(view_frame(), options)
  const wake = () => {
    if (wait_abort !== null) wait_abort.abort()
    if (wait_wake !== null) {
      const finish = wait_wake
      wait_wake = null
      finish()
    }
  }
  const control_wait = (ms) => {
    if (typeof control?.wait !== 'function') return null
    if (control_slot === null) {
      const pending = Promise.resolve().then(() => control.wait(ms)).then(
        (value) => {
          if (control_slot === pending) control_slot = null
          return value === true
        },
        () => {
          if (control_slot === pending) control_slot = null
          return false
        },
      )
      control_slot = pending
    }
    return control_slot
  }
  const deadline_ms = () => {
    if (shown) return null
    const at = now()
    const deadlines = [scanned + RESCAN_MS - at]
    if (rebuild !== null) deadlines.push(rescaled + RESCALE_MS - at)
    return Math.max(1, Math.ceil(Math.min(...deadlines)))
  }
  const wait_event = async () => {
    const ms = deadline_ms()
    const controller = new AbortController()
    wait_abort = controller
    const surface_task = typeof surface.wait === 'function'
      ? Promise.resolve()
        .then(() => surface.wait(ms === null ? undefined : ms, { signal: controller.signal }))
        .then((value) => ({ surface: value === true }), () => ({ surface: false }))
      : Promise.resolve().then(() => sleep(ms === null ? 0 : ms)).then(() => ({ surface: false }))
    const control_pending = control_wait(ms === null ? CONTROL_IDLE_MS : ms)
    const { promise: wake_promise, resolve: wake_now } = Promise.withResolvers()
    wait_wake = wake_now
    const tasks = [surface_task, wake_promise.then(() => ({ wake: true }))]
    if (control_pending !== null) tasks.push(control_pending.then((value) => ({ control: value === true })))
    const result = await Promise.race(tasks)
    if (wait_abort === controller) wait_abort = null
    if (wait_wake === wake_now) wait_wake = null
    if ((result.control === true || result.wake === true) && typeof surface.wait === 'function') controller.abort()
    return result.surface === true
  }
  const adopt = (next) => {
    if (next === null) return
    if (typeof current.inherit === 'function' && typeof next.source === 'function') current.inherit(next.source())
    else current = next
    prepared = null
    dirty = true
    wake()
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
    if (settings_on_show && typeof current.open_settings === 'function') current.open_settings()
    const frame = settings_on_show ? view_frame() : prepared ?? view_frame()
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
  const chain_list = (result) => {
    if (result === null || result === undefined || typeof result === 'boolean' || result instanceof Error) return []
    const raw = Array.isArray(result)
      ? result
      : Array.isArray(result.objects)
      ? result.objects
      : result.object !== undefined && result.object !== null
      ? [result.object]
      : result.id !== undefined
      ? [result]
      : []
    return raw.map(create_object).filter((entry) => entry !== null)
  }
  const save_settings = async (config) =>
    configure === null
      ? false
      : await Promise.resolve().then(() => configure(config)).then((value) => value === true, () => false)
  const run_control = async (effect) => {
    const command = String(effect.command ?? '')
    if (command === 'settings' && typeof current.open_settings === 'function' && current.open_settings()) {
      return { changed: true, keep: true }
    }
    await hide()
    if (operate !== null) await Promise.resolve().then(() => operate(command, effect)).catch(noop)
    return { changed: false, keep: command !== 'quit' }
  }
  const apply = async (event) => {
    if (event.type === 'toggle' && !allow_toggle()) return { changed: false, keep: true }
    const outcome = current.key(event)
    if (outcome.effect === null) return { changed: outcome.changed, keep: true }
    if (outcome.effect.type === 'browse') return { changed: await browse_effect(outcome.effect), keep: true }
    if (outcome.effect.type === 'settings') {
      const applied = await save_settings(outcome.effect.config)
      await save()
      return { changed: applied, keep: true }
    }
    if (outcome.effect.type === 'control') {
      await save()
      return run_control(outcome.effect)
    }
    await hide()
    if (outcome.effect.type === 'run') {
      await save()
      const result = await perform(outcome.effect)
      const chained = chain_list(result)
      if (chained.length > 0 && await show() === true) {
        open = true
        current.focus_objects(chained)
        await paint()
        return { changed: false, keep: true }
      }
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
    if (verb === 'settings') {
      if (!shown && (await show()) !== true) return true
      if (typeof current.open_settings === 'function' && current.open_settings()) dirty = true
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
  let stop_subscribe = null
  if (typeof subscribe === 'function') {
    const stop = await Promise.resolve().then(() => subscribe((next) => {
      if (next !== null && next !== undefined) adopt(next)
    })).catch(the_null)
    if (typeof stop === 'function') stop_subscribe = stop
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
    const changed = await wait_event()
    if (should_stop()) break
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
  if (stop_subscribe !== null) stop_subscribe()
  if (shown) await hide()
  await surface.close()
  return true
}

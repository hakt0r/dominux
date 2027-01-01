import { FD, waitFd } from 'rt:os'
import { create_typeface } from '../bar/typeface.js'
import { display_path, read_display } from '../display.js'
import { parse, read_config, USAGE } from './cli.js'
import { create_command } from './command.js'
import { catalog_path, config_path, normalize_config, sample_config, usage_path } from './config.js'
import { open_control, send_command } from './control.js'
import { apply_script, launcher_document } from './document.js'
import { perform as perform_exec } from './exec.js'
import { key_event } from './keys.js'
import { load_catalog_cached, load_catalog_snapshot, reindex } from './load.js'
import { create_painter, metrics_of } from './paint.js'
import { resolve_browse } from './scope.js'
import { control_path_of, surface_socket } from './socket.js'
import { open_surface } from './surface.js'
import { create_trace } from './trace.js'
import { create_usage, read_usage, save_usage } from './usage.js'
import { run_warm } from './warm.js'
import { sleep as default_sleep } from '../tray/sleep.js'
import { as_false, as_true, the_error, the_null, noop } from '../async.js'
const WIDTH = metrics_of(1000).width, GUTTER = 24
const READ_EVENTS = FD.READABLE | FD.HANGUP | FD.ERROR
const EMPTY_CATALOG = Object.freeze({ objects: Object.freeze([]), actions: Object.freeze([]) })
const idle = (surface, sleep) => typeof surface.wait === 'function' ? surface.wait() : sleep(0)
const wait_popup = async (handle, sleep) => {
  if (typeof handle.wait === 'function') return handle.wait()
  if (typeof handle.event_fd === 'function' || typeof handle.fd === 'function') {
    const read = typeof handle.event_fd === 'function' ? handle.event_fd : handle.fd
    const fd = Number(await Promise.resolve().then(read).catch(the_error))
    if (Number.isInteger(fd) && fd >= 0) {
      const revents = await waitFd(fd, READ_EVENTS).catch(the_error)
      return !(revents instanceof Error) && Number(revents) >= 0
    }
  }
  await sleep(0)
  return false
}
export { parse, read_config, resolve_browse }

export const view_height = (view = {}, milli = 1000) => {
  const metrics = metrics_of(milli), panes = Array.isArray(view.panes) ? view.panes : []
  let height = metrics.margin * 2 + metrics.header + metrics.footer + metrics.field
  for (const pane of panes) {
    if (pane.active !== true) continue
    height += (pane.rows ?? []).length * metrics.row
    if (pane.form) height += (pane.form.fields ?? []).length * metrics.row
  }
  return Math.max(metrics.min_height, Math.min(metrics.max_height, height))
}
const browse_into = async (target, effect, resolve) => {
  const scoped = await Promise.resolve().then(() => resolve(effect)).catch(the_null)
  return scoped === null ? false : target.enter_scope(scoped)
}
const reindex_catalog = (config) =>
  Promise.resolve().then(() => reindex(config, { cachePath: catalog_path() })).catch(the_null)
export const request_reindex = async (
  { flags = {}, config = {}, send = send_command, scan = reindex_catalog } = {},
) => {
  if (await send(control_path_of(flags), 'reindex')) return 'resident'
  const catalog = await scan(config)
  return catalog === null ? 'failed' : 'scanned'
}
const print_rows = (view, json) => {
  if (json) {
    console.log(JSON.stringify(view, null, 2))
    return
  }
  const pane = view.panes[view.stage]
  for (const [index, row] of pane.rows.entries()) {
    const marker = index === pane.cursor ? '>' : ' ', detail = row.detail === '' ? '' : `  ${row.detail}`
    console.log(`${marker} ${row.label}${detail}  [${row.kind}]`)
  }
  if (pane.rows.length === 0) console.log('(no matches)')
}
const perform_effect = (effect, config) => perform_exec(effect, { terminal: config.terminal })
export const run_surface = async (
  {
    command,
    surface,
    painter,
    config = {},
    perform = (effect) => perform_effect(effect, config),
    browse = (effect) => resolve_browse(effect),
    save = as_true,
    should_stop = () => false,
    sleep = default_sleep,
  } = {},
) => {
  let open = true
  const draw = async (options = {}) => {
    await surface.present(painter.paint(command.view()), options)
  }
  const shutdown = () => {
    open = false
  }
  const apply = async (event) => {
    const outcome = command.key(event)
    if (outcome.effect === null) {
      if (outcome.changed) await draw()
      return
    }
    if (outcome.effect.type === 'browse') {
      if (await browse_into(command, outcome.effect, browse)) await draw()
      return
    }
    shutdown()
    if (outcome.effect.type !== 'run') return
    await save()
    await perform(outcome.effect)
  }
  await draw({ map: true })
  while (open && !should_stop()) {
    const messages = await surface.pump()
    if (messages.length === 0) {
      await idle(surface, sleep)
      continue
    }
    for (const message of messages) {
      if (message.type === 'key') {
        const event = key_event(message)
        if (event !== null) await apply(event)
      } else if (message.type === 12 || message.type === 0) await draw()
      if (!open) break
    }
  }
  return true
}
const close_popup = async (handle) => {
  if (typeof handle.grab === 'function') await Promise.resolve().then(() => handle.grab(false)).catch(noop)
  await handle.close()
}
export const run_ui = async (
  {
    command,
    config = {},
    popup = null,
    refresh = null,
    refresh_initial = false,
    perform = (effect) => perform_effect(effect, config),
    browse = (effect) => resolve_browse(effect),
    save = as_true,
    should_stop = () => false,
    sleep = default_sleep,
  } = {},
) => {
  const opener = popup ?? (await import('../tray/popup.js')).create_popup(), first = command.view()
  const handle = await opener.open({
    document: launcher_document(first),
    x: -1,
    y: -1,
    width: WIDTH,
    height: view_height(first),
  })
  if (handle === null) return false
  const grabbed = typeof handle.grab === 'function'
    ? await Promise.resolve().then(() => handle.grab(true)).catch(as_false)
    : true
  if (grabbed === false) {
    await close_popup(handle)
    return false
  }
  let closed = false, current = command, dirty = false
  const shutdown = async () => {
    if (closed) return
    closed = true
    await close_popup(handle)
  }
  const push = async () => {
    const view = current.view()
    if (await handle.eval(apply_script(view)) === false) await handle.update(launcher_document(view))
  }
  const flush = async () => {
    if (!dirty) return
    dirty = false
    await push()
  }
  const refresh_now = async () => {
    if (refresh === null || closed) return
    const next = await Promise.resolve().then(refresh).catch(the_null)
    if (next === null || closed) return
    current = next
    dirty = false
    await push()
  }
  if (refresh_initial) Promise.resolve().then(refresh_now).catch(noop)
  const apply = async (event) => {
    const outcome = current.key(event)
    if (outcome.effect === null) {
      if (outcome.changed) dirty = true
      return false
    }
    if (outcome.effect.type === 'browse') {
      if (await browse_into(current, outcome.effect, browse)) {
        dirty = true
        await flush()
      }
      return false
    }
    if (outcome.effect.type === 'run') {
      await save()
      await shutdown()
      await perform(outcome.effect)
      return true
    }
    await shutdown()
    return true
  }
  const effect_event = (event) => event.type === 'run' || event.type === 'dismiss' || event.type === 'toggle'
  while (!should_stop() && (await handle.alive())) {
    const message = await handle.poll()
    if (message === null) {
      await flush()
      await wait_popup(handle, sleep)
      continue
    }
    if (message.type === 'key') {
      const event = key_event(message)
      if (event === null) continue
      if (effect_event(event)) await flush()
      if (await apply(event)) return true
      continue
    }
    if (message.type === 'select') {
      if (await apply({ type: 'select', index: Number(message.index) || 0 })) return true
      continue
    }
    if (message.type === 'run') {
      await flush()
      if (await apply({ type: 'run' })) return true
      continue
    }
    if (message.type === 'dismiss') break
  }
  await shutdown()
  return true
}

const open_fitted = async ({ socket, width, height, visible }) => {
  const surface = await open_surface({ socket, width, height, visible }),
    fitted_w = Math.min(width, Math.max(1, surface.screen.width - GUTTER)),
    fitted_h = Math.min(height, Math.max(1, surface.screen.height - GUTTER))
  if (fitted_w === width && fitted_h === height) return surface
  await surface.close()
  return open_surface({ socket, width: fitted_w, height: fitted_h, visible })
}
const build_command = (catalog, usage) =>
  create_command({ objects: catalog?.objects ?? [], actions: catalog?.actions ?? [], usage })
const make_refresh = (config, usage) => async () => {
  const next = await load_catalog_cached(config, { cachePath: catalog_path() }).catch(the_null)
  return next === null ? null : build_command(next, usage)
}
const make_painter = async ({ width, height, milli }) => {
  const metrics = metrics_of(milli)
  const [typeface, small] = await Promise.all([
    create_typeface({ height: metrics.face }),
    create_typeface({ height: metrics.small }),
  ])
  return { typeface, painter: create_painter({ width, height, typeface, small, milli }) }
}
export const run_resident = async (
  { command, usage, config, flags, save, refresh = null, initial_refresh = false, trace = () => {} },
) => {
  const socket = surface_socket(flags), { milli } = await read_display(display_path()), metrics = metrics_of(milli)
  const surface = await open_fitted({
    socket,
    width: metrics.width,
    height: view_height(command.view(), milli),
    visible: false,
  }).catch(the_null)
  if (surface === null) {
    console.error('dominux launcher: cannot open an X11 window (is $DISPLAY running?)')
    return 1
  }
  trace('surface')
  const control = await open_control(control_path_of(flags)).catch(the_null)
  if (control === null) return run_once({ command, surface, config, save, trace, milli })
  const refresh_command = typeof refresh === 'function' ? refresh : make_refresh(config, usage)
  const reindex = async () => {
    const next = await reindex_catalog(config)
    return next === null ? null : build_command(next, usage)
  }
  const [made, hotkey] = await Promise.all([
    make_painter({ width: surface.width, height: surface.height, milli }),
    surface.grab_hotkey().catch(as_false),
  ])
  const { typeface, painter } = made
  trace(typeface === null ? 'font bitmap' : 'font truetype')
  trace('painter')
  trace(hotkey ? 'hotkey' : 'no hotkey')
  let scaled_to = milli
  const rebuild = async () => {
    const scale = await read_display(display_path())
    if (scale.milli === scaled_to) return null
    const next = await open_fitted({
      socket,
      width: metrics_of(scale.milli).width,
      height: view_height(command.view(), scale.milli),
      visible: false,
    }).catch(the_null)
    if (next === null) return null
    scaled_to = scale.milli
    const made = await make_painter({ width: next.width, height: next.height, milli: scale.milli })
    const grabbed = await next.grab_hotkey().catch(as_false)
    trace(`rescaled ${scale.milli}`)
    return { surface: next, painter: made.painter, hotkey: grabbed }
  }
  const failure = await run_warm({
    command,
    surface,
    painter,
    control,
    refresh: refresh_command,
    refresh_now: initial_refresh,
    reindex,
    browse: (effect) => resolve_browse(effect),
    rebuild,
    visible: flags.daemon !== true,
    prewarm: flags.daemon === true,
    one_shot: flags.daemon !== true,
    hotkey,
    perform: (effect) => perform_effect(effect, config),
    save,
    trace,
  }).catch(the_error)
  if (failure instanceof Error) console.error(`dominux launcher: ${failure.message}`)
  await control.close()
  return 0
}
const run_once = async ({ command, surface, config, save, trace, milli = 1000 }) => {
  const { painter } = await make_painter({ width: surface.width, height: surface.height, milli })
  trace('painter')
  const grabbed = await Promise.resolve().then(() => surface.grab()).catch(as_false)
  if (grabbed === false) {
    await Promise.resolve().then(() => surface.ungrab()).catch(noop)
    await Promise.resolve().then(() => surface.unmap()).catch(noop)
    await surface.close()
    return 1
  }
  await run_surface({ command, surface, painter, config, save })
  await surface.close()
  return 0
}
export const run = async (argv = [], { toggled = false } = {}) => {
  const { flags, sources } = parse(argv)
  if (flags.help) {
    console.log(USAGE)
    return 0
  }
  if (flags.dumpConfig) {
    console.log(sample_config().trimEnd())
    return 0
  }
  if ((flags.json || flags.html) && flags.print === null) flags.print = ''
  const trace = create_trace(), socket = surface_socket(flags)
  const interactive = flags.print === null && flags.webkit !== true && flags.daemon !== true && flags.reindex !== true
  if (interactive && !toggled && (await send_command(control_path_of(flags), 'toggle'))) {
    trace('toggled')
    return 0
  }
  const config = normalize_config(await read_config(config_path(flags.config)), { sources })
  if (flags.reindex) {
    const outcome = await request_reindex({ flags, config })
    trace('reindex')
    return outcome === 'failed' ? 1 : 0
  }
  let catalog, refresh_initial = false
  if (flags.print !== null) catalog = await load_catalog_cached(config, { cachePath: catalog_path() })
  else {
    const snapshot = await load_catalog_snapshot(config, { cachePath: catalog_path() }).catch(the_null)
    catalog = snapshot === null ? EMPTY_CATALOG : snapshot.catalog
    refresh_initial = snapshot === null || snapshot.fresh === false
  }
  trace('catalog')
  const usage_file = config.usagePath ?? usage_path()
  const usage = create_usage({ entries: await read_usage(usage_file) }),
    command = build_command(catalog, usage)
  const save = () => save_usage(usage_file, usage.snapshot()).then(as_true, as_true)
  if (flags.print !== null) {
    command.key({ type: 'query', text: flags.print })
    if (flags.html) console.log(launcher_document(command.view()))
    else print_rows(command.view(), flags.json)
    return 0
  }
  if (flags.webkit) {
    const refresh = make_refresh(config, usage)
    if (!await run_ui({ command, config, save, refresh, refresh_initial })) {
      console.error('dominux launcher: the popup could not open (is WebKitGTK available?)')
      return 1
    }
    return 0
  }
  const refresh = make_refresh(config, usage)
  return run_resident({ command, usage, config, flags, save, refresh, initial_refresh: refresh_initial, trace })
}

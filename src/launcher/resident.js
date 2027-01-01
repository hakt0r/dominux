import { create_typeface } from '../bar/typeface.js'
import { display_path, read_display } from '../display.js'
import { open_control } from './control.js'
import { perform as perform_exec } from './exec.js'
import { create_painter, metrics_of } from './paint.js'
import { resolve_browse } from './scope.js'
import { control_path_of, surface_socket } from './socket.js'
import { open_surface } from './surface.js'
import { run_surface } from './ui.js'
import { window_height } from './view.js'
import { run_warm } from './warm.js'
import { as_false, the_error, the_null, noop } from '../async.js'
const GUTTER = 24
const open_fitted = async ({ socket, width, height, visible }) => {
  const surface = await open_surface({ socket, width, height, visible }),
    fitted_w = Math.min(width, Math.max(1, surface.screen.width - GUTTER)),
    fitted_h = Math.min(height, Math.max(1, surface.screen.height - GUTTER))
  if (fitted_w === width && fitted_h === height) return surface
  await surface.close()
  return open_surface({ socket, width: fitted_w, height: fitted_h, visible })
}
const make_painter = async ({ width, height, milli }) => {
  const metrics = metrics_of(milli)
  const [typeface, small] = await Promise.all([
    create_typeface({ height: metrics.face }),
    create_typeface({ height: metrics.small }),
  ])
  return { typeface, painter: create_painter({ width, height, typeface, small, milli }) }
}
const perform_effect = (session) => (effect) =>
  perform_exec(effect, { terminal: session.store.config.peek().terminal })
export const run_once = async ({ command, surface, session, trace, milli = 1000, settings = false }) => {
  const { painter } = await make_painter({ width: surface.width, height: surface.height, milli })
  trace('painter')
  const grabbed = await Promise.resolve().then(() => surface.grab()).catch(as_false)
  if (grabbed === false) {
    await Promise.resolve().then(() => surface.ungrab()).catch(noop)
    await Promise.resolve().then(() => surface.unmap()).catch(noop)
    await surface.close()
    return 1
  }
  if (settings === true && typeof command.open_settings === 'function') command.open_settings()
  await run_surface({
    command,
    surface,
    painter,
    config: session.store.config.peek(),
    perform: perform_effect(session),
    configure: session.configure,
    operate: session.operate,
    save: session.save,
  })
  await surface.close()
  return 0
}
export const run_resident = async ({ command, session, flags, trace = () => {} }) => {
  const socket = surface_socket(flags), { milli } = await read_display(display_path()), metrics = metrics_of(milli)
  const surface = await open_fitted({
    socket,
    width: metrics.width,
    height: window_height(session.store.config.peek().maxRows, milli),
    visible: false,
  }).catch(the_null)
  if (surface === null) {
    console.error('dominux launcher: cannot open an X11 window (is $DISPLAY running?)')
    return 1
  }
  trace('surface')
  const control = await open_control(control_path_of(flags)).catch(the_null)
  if (control === null) return run_once({ command, surface, session, trace, milli, settings: flags.settings === true })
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
      height: window_height(session.store.config.peek().maxRows, scale.milli),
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
    refresh: session.recheck,
    refresh_now: false,
    reindex: session.reindex,
    subscribe: session.subscribe,
    configure: session.configure,
    operate: session.operate,
    settings_on_show: flags.settings === true,
    browse: (effect) => resolve_browse(effect),
    rebuild,
    visible: flags.daemon !== true,
    prewarm: flags.daemon === true,
    one_shot: flags.daemon !== true,
    hotkey,
    perform: perform_effect(session),
    save: session.save,
    trace,
  }).catch(the_error)
  if (failure instanceof Error) console.error(`dominux launcher: ${failure.message}`)
  await control.close()
  return 0
}

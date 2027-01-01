import { onSignal, SIG, timeSignal } from 'rt:os'
import { effect } from 'rt:signals'
import { connect } from 'rt:x11'
import { env } from 'rt:io'
import { create_tooltip_window } from '../bar/tooltip-window.js'
import { config_path, load_config, normalize_config } from '../bar/config.js'
import { palette_of } from '../bar/theme.js'
import { HUD_HEIGHT, HUD_WIDTH, create_hud_faces, render_hud } from '../inspect/hud.js'
import { inspect_base, inspect_name } from '../inspect/paths.js'
import { self_pid } from '../inspect/pid.js'
import { read_snapshots, remove_snapshot, write_snapshot } from '../inspect/snapshot.js'
import { summarize } from '../inspect/summary.js'
import { the_error, the_null } from '../async.js'

const POLL_MS = 250
const WRITE_MS = 1000
const FRAME_MS = 40
const next_tick = (ticker) => {
  const { promise, resolve } = Promise.withResolvers()
  const initial = ticker.value
  let stop = null, settled = false
  const finish = () => {
    if (settled) return
    settled = true
    if (stop !== null) {
      stop()
      stop = null
    }
    resolve(ticker.value)
  }
  stop = effect(() => {
    if (ticker.value !== initial) finish()
  })
  if (settled) stop()
  return promise
}
const socket_of = (display) => {
  const match = /^:(\d+)/.exec(String(display ?? ''))
  if (match !== null) return `/tmp/.X11-unix/X${match[1]}`
  return String(display ?? '').includes('/') ? String(display) : '/tmp/.X11-unix/X0'
}
const overlay_geometry = async () => {
  const config = normalize_config(await load_config(config_path()))
  return { x: 16, y: Math.max(8, config.height + 10), width: HUD_WIDTH, height: HUD_HEIGHT, palette: palette_of(config.theme) }
}

export const run_overlay = async ({ display = env('DISPLAY') ?? ':1', socket = null, base: explicit = null } = {}) => {
  const base = explicit ?? inspect_base(), name = inspect_name('overlay'), pid = await self_pid()
  const stop = onSignal(SIG.SIGTERM), interrupt = onSignal(SIG.SIGINT)
  const startedAt = Date.now()
  const connection = await connect({ socket: socket ?? socket_of(display) }).catch(the_error)
  if (connection instanceof Error) {
    console.error(`dominux overlay: cannot connect to ${display}: ${connection.message}`)
    return 1
  }
  const overlay = await create_tooltip_window({
    connection,
    id_base: connection.id_base,
    root: connection.root,
    depth: connection.depth,
  }).catch(the_error)
  if (overlay instanceof Error) {
    await connection.close().catch(the_error)
    console.error(`dominux overlay: cannot create the overlay window: ${overlay.message}`)
    return 1
  }
  const faces = await create_hud_faces()
  const geometry = await overlay_geometry()
  const ticker = timeSignal(FRAME_MS)
  let last_read = 0, last_write = 0, last_key = '', failed = false
  const write_state = () =>
    write_snapshot(base, name, {
      schema: 1,
      kind: 'overlay',
      pid,
      display: String(display),
      x: geometry.x,
      y: geometry.y,
      width: geometry.width,
      height: geometry.height,
      startedAt,
      updatedAt: Date.now(),
    })
  await write_state()
  try {
    while (stop.value === 0 && interrupt.value === 0) {
      const at = Date.now()
      if (at - last_read >= POLL_MS) {
        last_read = at
        const records = await read_snapshots(base).catch(() => [])
        const summary = summarize(records, at)
        const scene = render_hud({ palette: geometry.palette, faces, summary, at })
        if (scene.key !== last_key) {
          last_key = scene.key
          const shown = await overlay.show({
            x: geometry.x,
            y: geometry.y,
            width: scene.width,
            height: scene.height,
            pixels: scene.pixels,
            key: scene.key,
          })
          if (shown instanceof Error) {
            console.error(`dominux overlay: present failed: ${shown.message}`)
            failed = true
            break
          }
        }
      }
      if (at - last_write >= WRITE_MS) {
        last_write = at
        await write_state().catch(the_null)
      }
      await next_tick(ticker)
    }
  } finally {
    await overlay.hide().catch(the_error)
    await overlay.close().catch(the_error)
    await connection.close().catch(the_error)
    await remove_snapshot(base, name)
    ticker.dispose?.()
    stop.dispose?.()
    interrupt.dispose?.()
  }
  return failed ? 1 : 0
}

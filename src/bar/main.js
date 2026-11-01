// bar — a shader-style status strip. The field is a WGSL compute pass; the
// engine falls back to a software raster when the runtime has no GPU. The same
// frame buffer is what a server-hosted bar would draw in-process.

import { args, onSignal, SIG } from 'rt:os'
import { env } from 'rt:io'
import { config_path, load_config, normalize_config, sample_config } from './config.js'
import { create_bar } from './index.js'
import { probe_shader } from './gpu.js'
import { connect_i3 } from './i3.js'
import { connect_surface } from './x11.js'

const SENSOR_MS = 250
const RECONNECT_MS = 3000
const RECONNECT_MAX_MS = 60000
const MIN_INTERVAL = 10
const DEFAULT_BACKGROUND = '#12121d'

const socket_of = (display) => {
  const match = /^:(\d+)/.exec(String(display ?? ''))
  if (match !== null) return `/tmp/.X11-unix/X${match[1]}`
  return String(display ?? '').includes('/') ? String(display) : null
}

const take = (argv, index, name) => ({ value: argv[index + 1], index: index + 1, name })

const parse = (argv) => {
  const options = {}
  const flags = { probe: false, dumpConfig: false, config: null }
  const put = (key, value) => {
    if (value === undefined) return
    const parsed = Number(value)
    if (Number.isFinite(parsed)) options[key] = parsed
  }
  for (let index = 0; index < argv.length; index++) {
    const arg = String(argv[index])
    const value = argv[index + 1]
    if (arg === '--probe') flags.probe = true
    else if (arg === '--dump-config') flags.dumpConfig = true
    else if (arg === '--config') { flags.config = value; index += 1 }
    else if (arg === '--display' || arg === '-d') { options.display = value; index += 1 }
    else if (arg === '--socket') { options.socket = value; index += 1 }
    else if (arg === '--height') { put('height', value); index += 1 }
    else if (arg === '--width') { put('width', value); index += 1 }
    else if (arg === '--fps') { put('fps', value); index += 1 }
    else if (arg === '--scale') { put('scale', value); index += 1 }
    else if (arg === '--position') { if (value !== undefined) options.position = value; index += 1 }
    else if (arg === '--software') options.software = true
    else if (arg.startsWith(':')) options.display = arg
  }
  return { options, flags }
}

const resolve_socket = (options) =>
  options.socket ?? socket_of(options.display) ?? socket_of(env('DISPLAY')) ?? '/tmp/.X11-unix/X1'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// A bar without i3 silently loses its workspaces; the reason must be visible.
const connect = async (socket) => {
  const connected = await connect_i3(socket).catch((error) => error)
  if (!(connected instanceof Error)) return connected
  console.error(`dominux bar: i3 ipc unavailable: ${connected.message}`)
  return null
}

export const run = async (argv = []) => {
  const { options, flags } = parse(argv)
  if (flags.probe) {
    console.log(JSON.stringify(await probe_shader()))
    return 0
  }
  if (flags.dumpConfig) {
    console.log(sample_config().trimEnd())
    return 0
  }
  const file = await load_config(config_path(flags.config))
  const config = normalize_config(file, options)
  const socket = resolve_socket(options)
  const surface = await connect_surface({
    socket,
    width: config.width,
    height: config.height,
    position: config.position,
    background: config.theme.panel ?? DEFAULT_BACKGROUND,
  })
  const bar = await create_bar({
    width: surface.width,
    height: surface.height,
    scale: config.scale,
    theme: config.theme,
    shader: !config.software,
  })
  console.error(`dominux bar: ${bar.backend} ${config.position} ${surface.width}x${surface.height} on ${socket}`)
  const interval = Math.max(MIN_INTERVAL, Math.floor(1000 / Math.max(1, config.fps)))
  const stop = onSignal(SIG.SIGTERM)
  const interrupt = onSignal(SIG.SIGINT)
  let last_sensors = 0
  let i3 = await connect(env('I3SOCK'))
  let retry_ms = RECONNECT_MS
  let next_i3 = Date.now() + retry_ms

  await bar.update()
  while (stop.value === 0 && interrupt.value === 0) {
    const now = Date.now()
    if (now - last_sensors >= SENSOR_MS) {
      await bar.update()
      last_sensors = now
    }
    if (i3 === null && now >= next_i3) {
      i3 = await connect(env('I3SOCK'))
      next_i3 = now + retry_ms
      retry_ms = i3 === null ? Math.min(RECONNECT_MAX_MS, retry_ms * 2) : RECONNECT_MS
    }
    if (i3 !== null) {
      const status = await i3.poll().catch(() => ({ closed: true }))
      if (status?.closed === true) {
        i3.close()
        i3 = null
        next_i3 = now + retry_ms
        retry_ms = Math.min(RECONNECT_MAX_MS, retry_ms * 2)
      } else if (status !== null) {
        retry_ms = RECONNECT_MS
        bar.set_status(status)
      }
    }
    await surface.present(await bar.frame(now / 1000))
    await sleep(interval)
  }
  if (i3 !== null) i3.close()
  surface.close()
  return 0
}

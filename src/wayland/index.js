// index — the public waylandX entry point. Opt-in, and never fatal.

import { env } from 'rt:io'
import { create_data_bridge } from './data.js'
import { open_display } from './display.js'
import { build_keymap } from './keymap.js'
import { create_seat } from './seat.js'
import { create_surface_mapper, open_commands, output_update, session_scale } from './surface.js'

const noop = () => {}
const the_null = () => null
const the_error = (error) => error

const off = (state) => !(state.waylandSurfaces instanceof Map) || !state.waylandCommands
const applied = (result) => !(result instanceof Error) && !(typeof result === 'number' && result < 0)

const apply_one = (commands, entry, scale) =>
  commands.surface_scale(entry.id, scale).catch(the_error).then(applied)

const apply_all = async (surfaces, commands, scale) => {
  let count = 0
  for (const entry of surfaces.values()) if (await apply_one(commands, entry, scale)) count += 1
  return count
}

const apply_output = (state) =>
  Promise.resolve()
    .then(() => output_update(state, state.waylandCommands))
    .then(applied)
    .catch(() => false)

export const wayland_socket_name = (display) => `dominux-${display}-wayland`

export const apply_wayland_scale = async (state) => {
  if (off(state)) return 0
  const count = await apply_all(state.waylandSurfaces, state.waylandCommands, session_scale(state))
  await apply_output(state)
  return count
}

const enabled = (config) => {
  if (config?.wayland === false) return false
  if (config?.wayland === true) return true
  return env('DOMINUX_WAYLAND') === '1'
}

const display_number = (state, config) => {
  const value = Number(config?.display ?? state?.config?.display ?? 0)
  return Number.isInteger(value) ? value : 0
}

export const open_wayland = async (state, config = {}) => {
  if (!enabled(config)) return null
  const name = wayland_socket_name(display_number(state, config))
  const library = config.wlLibrary ?? undefined
  const commands = await open_commands(library).catch(the_null)
  if (commands === null) return null
  const mapper = create_surface_mapper(state, commands)
  let data = null
  const forward = typeof config.onEvent === 'function' ? config.onEvent : noop
  const on_event = async (event) => {
    data?.handle(event)
    await Promise.resolve().then(() => forward(event)).catch(noop)
    const failed = await Promise.resolve().then(() => mapper.handle(event)).catch(the_error)
    if (failed instanceof Error) console.error('dominux: wayland event failed:', failed.stack ?? failed)
  }
  const display = await open_display(name, on_event, { library }).catch(the_null)
  if (display === null) return null
  data = create_data_bridge(state, { call: display.call })
  state.waylandSurfaces = mapper.surfaces
  state.waylandCommands = commands
  state.waylandData = data
  const seat = create_seat({ call: display.call })
  state.waylandSeat = seat
  state.waylandDisplay = display
  state.waylandKeymapRefresh = () => display.set_keymap(build_keymap(state))
  await display.set_keymap(build_keymap(state))
  const dispatch = async (target) => {
    await display.dispatch()
    await data.sync()
    await mapper.sync(target ?? state)
  }
  const present = async () => {
    await mapper.present()
    await display.flush_clients()
  }
  const stop = async () => {
    if (data !== null) await data.stop().catch(noop)
    await display.stop()
  }
  return { fd: display.fd, dispatch, present, stop, seat, data }
}

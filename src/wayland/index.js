// index — the public waylandX entry point. Opt-in, and never fatal.

import { env } from 'rt:io'
import { open_display } from './display.js'
import { build_keymap } from './keymap.js'
import { create_seat } from './seat.js'
import { create_surface_mapper, open_commands } from './surface.js'

const noop = () => {}
const the_null = () => null
const the_error = (error) => error

export const wayland_socket_name = (display) => `dominux-${display}-wayland`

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
  const forward = typeof config.onEvent === 'function' ? config.onEvent : noop
  const on_event = async (event) => {
    await Promise.resolve().then(() => forward(event)).catch(noop)
    const failed = await Promise.resolve().then(() => mapper.handle(event)).catch(the_error)
    if (failed instanceof Error) console.error('dominux: wayland event failed:', failed.stack ?? failed)
  }
  const display = await open_display(name, on_event, { library }).catch(the_null)
  if (display === null) return null
  state.waylandSurfaces = mapper.surfaces
  const seat = create_seat({ call: display.call })
  state.waylandSeat = seat
  await display.set_keymap(build_keymap(state))
  const dispatch = async (target) => {
    await display.dispatch()
    await mapper.sync(target ?? state)
  }
  const present = () => mapper.present()
  return { fd: display.fd, dispatch, present, stop: display.stop, seat }
}

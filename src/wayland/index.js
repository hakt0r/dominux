// index — the public waylandX entry point. Opt-in, and never fatal.

import { env } from 'rt:io'
import { open_display } from './display.js'

const noop = () => {}
const the_null = () => null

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
  const on_event = typeof config.onEvent === 'function' ? config.onEvent : noop
  const library = config.wlLibrary ?? undefined
  const display = await open_display(name, on_event, { library }).catch(the_null)
  if (display === null) return null
  return { fd: display.fd, dispatch: display.dispatch, stop: display.stop }
}

// wayland-surface — the pure decisions that map a wl_surface onto an X window.

import { EVENT_MASK } from 'rt:x11/server/protocol/opcodes.js'
import { create_state } from '../src/server/state.js'
import { root_window } from 'rt:x11/server/windows.js'
import { EVENT_TYPES } from '../src/wayland/events.js'
import { create_surface_mapper } from '../src/wayland/surface.js'

const encoder = new TextEncoder()
const new_state = (width, height) =>
  create_state({
    width,
    height,
    mmWidth: Math.round((width * 25.4) / 96),
    mmHeight: Math.round((height * 25.4) / 96),
  })

const recorder = () => {
  const calls = {
    configure: [],
    frame_done: [],
    release_buffer: [],
    close_surface: [],
    buffer_copy: [],
    buffer_fd: [],
    popup_done: [],
    decoration: [],
    surface_scale: [],
  }
  const record = (name, result = 0) => (...args) => {
    calls[name].push(args)
    return Promise.resolve(typeof result === 'function' ? result(...args) : result)
  }
  return {
    calls,
    commands: {
      configure: record('configure'),
      frame_done: record('frame_done'),
      release_buffer: record('release_buffer'),
      close_surface: record('close_surface'),
      buffer_copy: record('buffer_copy'),
      buffer_fd: record('buffer_fd'),
      popup_done: record('popup_done'),
      decoration: record('decoration'),
      surface_scale: record('surface_scale'),
    },
  }
}

const wm_client = (state, id = 99) => {
  const client = { id, out: [], sequence: 0, little: true, closed: false }
  state.clients.push(client)
  root_window(state).attributes.eventMasks.set(id, EVENT_MASK.SubstructureRedirect)
  return client
}

const setup = ({ wm = false } = {}) => {
  const state = new_state(800, 600)
  if (wm) wm_client(state)
  const { calls, commands } = recorder()
  return { state, calls, mapper: create_surface_mapper(state, commands) }
}

const open_surface = async (mapper, id = 7) => {
  await mapper.handle({ type: EVENT_TYPES.SURFACE_NEW, a: id })
  return mapper.surfaces.get(id)
}

const refused_fd = (calls) => (...args) => {
  calls.buffer_fd.push(args)
  return Promise.resolve(-1)
}

const text_of = (property) => new TextDecoder().decode(property.data)

const wm_client_events = (state) => state.clients.some((client) => client.id === 99 && client.out.length > 0)

const headless_map = async (state, id = 7) => {
  const { calls, commands } = recorder()
  state.backend = { headless: true }
  commands.buffer_fd = refused_fd(calls)
  const mapper = create_surface_mapper(state, commands)
  await open_surface(mapper, id)
  await mapper.handle({ type: EVENT_TYPES.TOPLEVEL, a: id, text: '' })
  await mapper.sync(state)
  return { calls, commands, mapper }
}

const setup_with = (state) => {
  const { calls, commands } = recorder()
  state.backend = { headless: true }
  return { calls, commands, mapper: create_surface_mapper(state, commands) }
}

export {
  encoder,
  headless_map,
  new_state,
  open_surface,
  recorder,
  refused_fd,
  setup,
  setup_with,
  text_of,
  wm_client,
  wm_client_events,
}

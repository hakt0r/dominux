import { closeFd } from 'rt:io'
import { absolute_position, destroy_subtree } from 'rt:x11/server/windows.js'
import { free_resource } from 'rt:x11/server/resources.js'
import { mark_damage } from 'rt:x11/server/damage.js'
import { notify_destroy } from 'rt:x11/server/events.js'
import { clear_owner_of } from 'rt:x11/server/selections.js'
import { release_client_grabs } from 'rt:x11/server/grabs.js'
import { noop, the_error } from '../../async.js'
import { release_client_id } from '../connection.js'
import { drawable_destroy, expose_area, scene_changed } from '../drawables.js'
import { sync_pointer_cursor } from '../input.js'
import { master_pairs } from '../input/state.js'
import { close_fds } from './io.js'
const outer_box = (state, window) => {
  const origin = absolute_position(state, window)
  const width = window.width + window.borderWidth * 2, height = window.height + window.borderWidth * 2
  return { x: origin.x - window.borderWidth, y: origin.y - window.borderWidth, width, height }
}
export const destroy_window = (state, window, silent = false) => {
  const box = outer_box(state, window)
  if (!silent) notify_destroy(state, window)
  clear_owner_of(state, window.id)
  destroy_subtree(state, window, destroy_window)
  drawable_destroy(state, window)
  free_resource(state, window.id)
  mark_damage(state, state.screen.root, box.x, box.y, box.width, box.height)
  expose_area(state, box)
  scene_changed(state)
}
const free_client = (state, client) => {
  const owned = [...state.resources.values()].filter((record) => record.owner === client.id)
  const retained = client?.closeDownMode === 1 || client?.closeDownMode === 2
  for (const record of owned) {
    if (record.id === state.screen.root) continue
    if (record.type === 'window') {
      if (!retained) destroy_window(state, record)
      else record.owner = 0
      continue
    }
    if (record.type === 'pixmap' && !retained) drawable_destroy(state, record)
    free_resource(state, record.id)
  }
}
const close_fd_default = (fd) => Promise.resolve().then(() => closeFd(fd)).catch(the_error)
const close_socket_default = (client) => {
  if (client.socket && typeof client.socket.close === 'function') {
    return Promise.resolve().then(() => client.socket.close()).catch(noop)
  }
  if (client.fd >= 0) return Promise.resolve().then(() => closeFd(client.fd)).catch(noop)
  return Promise.resolve()
}
export const close_transport = async (client, ops = {}) => {
  const closer = ops.close_fd ?? close_fd_default, close_socket = ops.close_socket ?? close_socket_default
  await close_fds(client.outFds, closer)
  await close_fds(client.fds, closer)
  client.outFds = []
  client.fds = []
  await close_socket(client)
  return null
}
export const reap = async (state, log, ops = {}) => {
  const closed = state.clients.filter((client) => client.closed)
  for (const client of closed) {
    release_client_id(state, client.id)
    release_client_grabs(state, client)
    free_client(state, client)
    await close_transport(client, ops)
    state.clients = state.clients.filter((other) => other !== client)
    log.debug('client', 'closed', { id: client.id })
  }
  if (closed.length > 0) { for (const pair of master_pairs(state)) sync_pointer_cursor(state, undefined, pair) }
}

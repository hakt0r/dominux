// dnd_inbox — drains X ClientMessage/selection events for drag sessions.

import { absolute_position } from 'rt:x11/server/windows.js'
import { decode_local_event } from 'rt:x11/server/selections.js'
import { DND_ACTIONS } from './events.js'
import {
  action_atom_id,
  action_of_atom,
  decode_client_message,
  send_xdnd,
  types_from_message,
  unpack_position,
} from './xdnd.js'

export const drain_source_client = (state, handlers) => {
  const client = state.xdndClient
  if (client === undefined || client === null || !Array.isArray(client.out)) return
  const keep = []
  for (const packet of client.out) {
    const request = decode_local_event(packet)
    if (request !== null && request.kind === 'request') {
      handlers.request(request)
      continue
    }
    const message = decode_client_message(packet)
    if (message === null) {
      keep.push(packet)
      continue
    }
    const type = state.atoms.name(message.typeId)
    if (type === 'XdndStatus') handlers.status(message)
    else if (type === 'XdndFinished') handlers.finished(message)
    else keep.push(packet)
  }
  client.out.length = 0
  for (const packet of keep) client.out.push(packet)
}

const position_target = (state, drag, message, hooks) => {
  const root = unpack_position(message.data[2])
  const window = state.resources.get(drag.destWindow)
  const origin = window === undefined ? { x: 0, y: 0 } : absolute_position(state, window)
  drag.x = root.x - origin.x
  drag.y = root.y - origin.y
  drag.sourceAction = action_of_atom(state, message.data[4]) || DND_ACTIONS.COPY
  if (drag.action === DND_ACTIONS.NONE) drag.action = drag.sourceAction
  hooks.fire('dnd_target_motion', drag.id, drag.x, drag.y)
  send_xdnd(state, drag.sourceWindow, 'XdndStatus', [
    drag.destWindow, drag.accepted ? 3 : 2, 0, 0, action_atom_id(state, drag.action),
  ])
  return drag
}

export const drain_target_client = (state, hooks) => {
  const client = state.waylandClient
  if (client === undefined || client === null || !Array.isArray(client.out)) return
  const keep = []
  for (const packet of client.out) {
    const message = decode_client_message(packet)
    if (message === null) {
      keep.push(packet)
      continue
    }
    const type = state.atoms.name(message.typeId)
    if (type === 'XdndEnter') {
      const surface = hooks.surface_for_window(message.window)
      if (surface === null) continue
      const drag = hooks.create_drag(message, surface)
      drag.mimes = types_from_message(state, message)
      hooks.fire('dnd_target_begin', drag.id, drag.surface, drag.mimes.join('\n'))
      hooks.fire('dnd_target_enter', drag.id, drag.surface, 0, 0)
      continue
    }
    const drag = hooks.drag_for_window(message.window)
    if (drag === null) continue
    if (type === 'XdndPosition') position_target(state, drag, message, hooks)
    if (type === 'XdndLeave') {
      hooks.fire('dnd_target_leave', drag.id)
      hooks.cleanup(drag, 'left')
    }
    if (type === 'XdndDrop') {
      drag.state = 'dropping'
      hooks.fire('dnd_target_drop', drag.id)
    }
  }
  client.out.length = 0
  for (const packet of keep) client.out.push(packet)
}

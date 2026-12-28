// dnd_model — pure drag-record constructors and action negotiation.

import { DND_ACTIONS } from './events.js'
import { append_mime_text, flush_mime_text } from './mimes.js'

export const choose_action = (actions, preferred) => {
  if ((preferred & actions) !== 0 && preferred !== 0) return preferred
  for (const option of [DND_ACTIONS.COPY, DND_ACTIONS.MOVE, DND_ACTIONS.LINK, DND_ACTIONS.ASK]) {
    if ((actions & option) !== 0) return option
  }
  return DND_ACTIONS.NONE
}

export const create_outgoing_drag = (event, pointer = { x: 0, y: 0 }) => {
  const drag = {
    id: event.a,
    source: event.a,
    kind: 'wayland-source',
    origin: event.b,
    icon: event.c,
    serial: event.d,
    actions: Number(event.width) | 0,
    preferred: Number(event.height) | 0,
    action: DND_ACTIONS.NONE,
    mimes: [],
    pending: '',
    state: 'dragging',
    target: null,
    entered: false,
    accepted: false,
    acceptedAction: DND_ACTIONS.NONE,
    x: Number(pointer?.x) || 0,
    y: Number(pointer?.y) || 0,
  }
  append_mime_text(drag, event.text)
  flush_mime_text(drag)
  return drag
}

export const create_incoming_drag = (id, message, surface) => ({
  id,
  kind: 'x-source',
  sourceWindow: message.data[0],
  destWindow: message.window,
  surface,
  mimes: [],
  actions: DND_ACTIONS.COPY | DND_ACTIONS.MOVE | DND_ACTIONS.LINK,
  preferred: DND_ACTIONS.NONE,
  action: DND_ACTIONS.COPY,
  accepted: false,
  state: 'entered',
  x: 0,
  y: 0,
})

import { DND_ACTIONS } from './events.js'
import { append_mime_text, flush_mime_text } from './mimes.js'
export const ACTIVE_STATES = new Set(['started', 'dragging', 'dropping'])
const ACTION_ORDER = [DND_ACTIONS.COPY, DND_ACTIONS.MOVE, DND_ACTIONS.LINK, DND_ACTIONS.ASK]
export const choose_action = (
  actions,
  preferred,
) => ((preferred & actions) !== 0 && preferred !== 0
  ? preferred
  : ACTION_ORDER.find((option) => (actions & option) !== 0) ?? DND_ACTIONS.NONE)
export const same_target = (a, b) =>
  a !== null && a !== undefined && b !== null && a.kind === b.kind &&
  (b.kind === 'x' ? a.window.id === b.window.id : a.surface === b.surface)
const outgoing_drag_record = (event, pointer) => ({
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
  accepted: false,
  acceptedAction: DND_ACTIONS.NONE,
  x: Number(pointer?.x) || 0,
  y: Number(pointer?.y) || 0,
})
export const create_outgoing_drag = (event, pointer = { x: 0, y: 0 }) => {
  const drag = outgoing_drag_record(event, pointer)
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
export const client_of = (state, window) => (state.clients ?? []).find((entry) => entry.id === window?.owner) ?? null
export const active_drag_of = (drags) => {
  let found = null
  for (const drag of drags.values()) if (ACTIVE_STATES.has(drag.state)) found = drag
  return found
}
export const drag_for_window_of = (drags, windowId) =>
  [...drags.values()].reverse().find((entry) =>
    entry.kind === 'wayland-source' && entry.target?.kind === 'x' && entry.target.window.id === windowId
  ) ?? null

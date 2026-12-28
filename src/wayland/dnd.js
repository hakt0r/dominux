import { absolute_position } from 'rt:x11/server/windows.js'; import * as x11 from 'rt:x11/server/selections.js'; import { load_shim } from '../backend/shim.js'; import { pointer_window } from '../server/input/hit.js'; import { DND_ACTIONS, EVENT_TYPES } from './events.js'; import { append_mime_text, flush_mime_text, targets_bytes, x_target_for } from './mimes.js'; import { EMPTY, create_property_writer, create_read_pump, create_supply_queue, create_x_run_pump } from './xfer.js'; import {
  action_atom_id, action_of_atom, decode_client_message, ensure_xdnd_source, enter_data, has_xdnd_aware,
  pack_position, reset_xdnd_owner, send_xdnd, types_from_message, unpack_position, } from './xdnd.js'
const the_error = (error) => error; const the_null = () => null; const noop = () => {}; const ACTIVE_STATES = new Set(['started', 'dragging', 'dropping']); const ACTION_ORDER = [DND_ACTIONS.COPY, DND_ACTIONS.MOVE, DND_ACTIONS.LINK, DND_ACTIONS.ASK]; const choose_action = (actions, preferred) => ((preferred & actions) !== 0 && preferred !== 0 ? preferred : ACTION_ORDER.find((option) => (actions & option) !== 0) ?? DND_ACTIONS.NONE); const same_target = (a, b) => a !== null && a !== undefined && b !== null && a.kind === b.kind && (b.kind === 'x' ? a.window.id === b.window.id : a.surface === b.surface); const create_outgoing_drag = (event, pointer = { x: 0, y: 0 }) => {
  const drag = {
    id: event.a, source: event.a, kind: 'wayland-source', origin: event.b, icon: event.c, serial: event.d,
    actions: Number(event.width) | 0, preferred: Number(event.height) | 0, action: DND_ACTIONS.NONE,
    mimes: [], pending: '', state: 'dragging', target: null, accepted: false, acceptedAction: DND_ACTIONS.NONE,
    x: Number(pointer?.x) || 0, y: Number(pointer?.y) || 0, }
  append_mime_text(drag, event.text); flush_mime_text(drag); return drag }
const create_incoming_drag = (id, message, surface) => ({
  id, kind: 'x-source', sourceWindow: message.data[0], destWindow: message.window, surface, mimes: [],
  actions: DND_ACTIONS.COPY | DND_ACTIONS.MOVE | DND_ACTIONS.LINK, preferred: DND_ACTIONS.NONE,
  action: DND_ACTIONS.COPY, accepted: false, state: 'entered', x: 0, y: 0, })
const client_of = (state, window) => (state.clients ?? []).find((entry) => entry.id === window?.owner) ?? null; export const create_dnd_bridge = (state, host = {}, options = {}) => {
  const drags = new Map(); const incomingWindows = new Map(); const now = options.now ?? (() => state.time ?? Date.now()); let io = options.io ?? null; let nextDrag = 1; const atom = (name) => state.atoms.intern(name); const has = (name) => typeof host?.has === 'function' && host.has(name); const call = (name, ...args) => Promise.resolve(host?.call?.(name, ...args)).then(Number).catch(the_error); const fire = (name, ...args) => {
    const result = host?.call?.(name, ...args); if (result !== null && typeof result?.catch === 'function') result.catch(noop); return result }
  const io_of = () => (io !== null ? Promise.resolve(io) : (io = load_shim().catch(the_null))); const property = create_property_writer({ state, now, atom }); const supplier = create_supply_queue({ io_of, call, has }); const read = create_read_pump({
    io_of,
    on_complete: (context, data) => {
      const request = context.request; const window = state.resources.get(request.requestor); const client = client_of(state, window); if (window !== undefined && client !== null) property.write(window, client, request, data, request.target, 8) }, })
  const finish_run = (request, data) => (supplier.queue(request.token, data ?? EMPTY, 'data'), null); const empty_run = (request, _kind, token) => (supplier.queue(token, EMPTY, 'data'), null); const runs = create_x_run_pump({ state, selections: x11, now, atom, on_finish: finish_run, on_empty: empty_run }); const active_drag = () => {
    let found = null; for (const drag of drags.values()) if (ACTIVE_STATES.has(drag.state)) found = drag; return found }
  const answer_selection = (request) => {
    const drag = [...drags.values()].reverse().find((entry) => entry.kind === 'wayland-source' && (entry.state === 'dropping' || entry.state === 'dragging')) ?? null; const window = state.resources.get(request.requestor); const client = client_of(state, window); if (drag === null || window === undefined || client === null) return property.fail(window, client, request); const target = state.atoms.name(request.target); if (target === 'TARGETS') return property.write(window, client, request, targets_bytes(drag.mimes, client.little, state.atoms), atom('ATOM'), 32) && null; const mime = drag.mimes.find((candidate) => x_target_for(candidate) === target); if (mime === undefined) return property.fail(window, client, request); call('drag_read', drag.id, mime).then((fd) => {
      if (!(fd >= 0)) return (property.fail(window, client, request), null); return read.start(fd, { request, drag }) }).catch(the_error)
    return null }
  const surface_for_window = (windowId) => {
    if (!(state.waylandSurfaces instanceof Map)) return null; for (const entry of state.waylandSurfaces.values()) if ((entry.window?.id ?? entry.window) === windowId) return entry.id; return null }
  const target_at_pointer = () => {
    const window = pointer_window(state); if (window === null || window === undefined || window.mapped === false) return null; if (state.waylandClient !== undefined && window.owner === state.waylandClient.id) {
      const surface = surface_for_window(window.id); return surface === null ? null : { kind: 'wayland', surface } }
    return has_xdnd_aware(state, window) ? { kind: 'x', window } : null }
  const leave_target = (drag) => {
    const target = drag.target; if (target === null || target === undefined) return null; if (target.kind === 'x') send_xdnd(state, target.window.id, 'XdndLeave', [ensure_xdnd_source(state).window.id, 0, 0, 0, 0])
    else fire('dnd_target_leave', drag.id); drag.target = null; return null }
  const send_position = (drag, target, x, y) => {
    if (!same_target(drag.target, target)) {
      leave_target(drag); drag.target = target; if (target.kind === 'x') send_xdnd(state, target.window.id, 'XdndEnter', enter_data(state, ensure_xdnd_source(state).window.id, drag.mimes))
      else {
        fire('dnd_target_enter', drag.id, target.surface, x, y); return drag } }
    if (target.kind === 'x') {
      send_xdnd(state, target.window.id, 'XdndPosition', [ensure_xdnd_source(state).window.id, 0, pack_position(x, y),
        now() | 0, action_atom_id(state, choose_action(drag.actions, drag.preferred))]) } else fire('dnd_target_motion', drag.id, x, y)
    drag.x = x; drag.y = y; drag.action = choose_action(drag.actions, drag.preferred); return drag }
  const cleanup = (drag, flag) => {
    drag.state = flag; incomingWindows.forEach((id, window) => { if (id === drag.id) incomingWindows.delete(window) }); if (drag.kind === 'wayland-source' && ![...drags.values()].some((entry) => entry !== drag && entry.kind === 'wayland-source' && ACTIVE_STATES.has(entry.state))) reset_xdnd_owner(state); return drag }
  const send_finished = (drag, accepted, action) => send_xdnd(state, drag.sourceWindow, 'XdndFinished', [drag.destWindow, accepted ? 1 : 0, action_atom_id(state, action)]); const handle_status = (drag, message) => {
    if (drag.target?.kind !== 'x' || message.data[0] !== drag.target.window.id) return null; const accepted = (message.data[1] & 1) !== 0; drag.accepted = accepted; drag.acceptedAction = accepted ? action_of_atom(state, message.data[4]) || drag.action : DND_ACTIONS.NONE; fire('dnd_source_action', drag.id, accepted ? drag.acceptedAction : DND_ACTIONS.NONE); return drag }
  const handle_finished = (drag, message) => {
    if (drag.target?.kind !== 'x' || message.data[0] !== drag.target.window.id) return null; const accepted = (message.data[1] & 1) !== 0; const action = action_of_atom(state, message.data[2]) || drag.acceptedAction; if (accepted && action !== DND_ACTIONS.NONE) fire('dnd_finished', drag.id, action)
    else fire('dnd_cancelled', drag.id); return cleanup(drag, accepted ? 'finished' : 'cancelled') }
  const position_target = (drag, message) => {
    const root = unpack_position(message.data[2]); const window = state.resources.get(drag.destWindow); const origin = window === undefined ? { x: 0, y: 0 } : absolute_position(state, window); drag.x = root.x - origin.x; drag.y = root.y - origin.y; drag.sourceAction = action_of_atom(state, message.data[4]) || DND_ACTIONS.COPY; if (drag.action === DND_ACTIONS.NONE) drag.action = drag.sourceAction; fire('dnd_target_motion', drag.id, drag.x, drag.y); send_xdnd(state, drag.sourceWindow, 'XdndStatus', [drag.destWindow, drag.accepted ? 3 : 2, 0, 0, action_atom_id(state, drag.action)]); return drag }
  const drain = (client, handle) => {
    if (client === undefined || client === null || !Array.isArray(client.out)) return; const keep = []; for (const packet of client.out) if (!handle(packet)) keep.push(packet); client.out.length = 0; for (const packet of keep) client.out.push(packet) }
  const drag_for_window = (windowId) => [...drags.values()].reverse().find((entry) =>
    entry.kind === 'wayland-source' && entry.target?.kind === 'x' && entry.target.window.id === windowId) ?? null
  const drain_x_source = () => drain(state.xdndClient, (packet) => {
    const request = x11.decode_local_event(packet); if (request !== null && request.kind === 'request') return answer_selection(request), true; const message = decode_client_message(packet); if (message === null) return false; const type = state.atoms.name(message.typeId); if (type !== 'XdndStatus' && type !== 'XdndFinished') return false; const drag = drag_for_window(message.data[0]); if (drag !== null) {
      if (type === 'XdndStatus') handle_status(drag, message)
      else handle_finished(drag, message) }
    return true })
  const drain_x_inbox = () => drain(state.waylandClient, (packet) => {
    const message = decode_client_message(packet); if (message === null) return false; const type = state.atoms.name(message.typeId); if (type === 'XdndEnter') {
      const surface = surface_for_window(message.window); if (surface === null) return true; const drag = create_incoming_drag(nextDrag++, message, surface); drags.set(drag.id, drag); incomingWindows.set(drag.destWindow, drag.id); drag.mimes = types_from_message(state, message); fire('dnd_target_begin', drag.id, drag.surface, drag.mimes.join('\n')); fire('dnd_target_enter', drag.id, drag.surface, 0, 0); return true }
    const id = incomingWindows.get(message.window); const drag = id === undefined ? null : drags.get(id) ?? null; if (drag === null) return true; if (type === 'XdndPosition') position_target(drag, message); if (type === 'XdndLeave') {
      fire('dnd_target_leave', drag.id); cleanup(drag, 'left') }
    if (type === 'XdndDrop') {
      drag.state = 'dropping'; fire('dnd_target_drop', drag.id) }
    return true })
  const drag_motion = (event) => {
    const drag = drags.get(event.a) ?? active_drag(); if (drag === null || drag.kind !== 'wayland-source') return null; if (event.b >= 0) return send_position(drag, { kind: 'wayland', surface: event.b }, event.c, event.d); const target = target_at_pointer(); return target === null ? leave_target(drag) : send_position(drag, target, event.c, event.d) }
  const drag_drop = (event) => {
    const drag = drags.get(event.a) ?? active_drag(); if (drag === null) return null; if (drag.kind === 'x-source') {
      drag.state = 'dropping'; fire('dnd_target_drop', drag.id); return drag }
    const target = event.b >= 0 ? { kind: 'wayland', surface: event.b } : (drag.target ?? target_at_pointer()); if (target === null) {
      fire('dnd_cancelled', drag.id); return cleanup(drag, 'cancelled') }
    if (!same_target(drag.target, target)) send_position(drag, target, event.c, event.d); drag.state = 'dropping'; if (target.kind === 'x') send_xdnd(state, target.window.id, 'XdndDrop', [ensure_xdnd_source(state).window.id, 0, now() | 0, 0, 0])
    else fire('dnd_target_drop', drag.id); fire('dnd_source_drop_performed', drag.id); return drag }
  const on_drag_leave = (event) => {
    const drag = drags.get(event.a) ?? active_drag(); if (drag === null) return null; if (drag.kind !== 'x-source') return leave_target(drag); fire('dnd_target_leave', drag.id); return cleanup(drag, 'left') }
  const on_drag_finish = (event) => {
    const drag = drags.get(event.a); if (drag === undefined) return null; if (drag.kind === 'x-source') {
      const action = Number(event.b) || drag.action; drag.action = action; send_finished(drag, action !== 0, action); return cleanup(drag, action !== 0 ? 'finished' : 'cancelled') }
    const accepted = (Number(event.b) & 0xff) !== 0; if (accepted) fire('dnd_finished', drag.id, Number(event.b))
    else fire('dnd_cancelled', drag.id); return cleanup(drag, accepted ? 'finished' : 'cancelled') }
  const send_target_status = (drag) =>
    drag.kind !== 'x-source' ? null
      : (send_xdnd(state, drag.sourceWindow, 'XdndStatus', [drag.destWindow, drag.accepted ? 3 : 2, 0, 0, action_atom_id(state, drag.action)]), null)
  const on_accept = (event) => {
    const drag = drags.get(event.a); if (drag === undefined) return null; drag.accepted = true; if (Number.isFinite(Number(event.c)) && Number(event.c) > 0) drag.actions = Number(event.c); if (event.text) drag.acceptedMime = event.text; if (drag.kind === 'x-source' && drag.action === DND_ACTIONS.NONE) drag.action = choose_action(drag.actions, drag.preferred); send_target_status(drag); return drag }
  const on_target_actions = (event) => {
    const drag = drags.get(event.a); if (drag === undefined) return null; drag.actions = Number(event.b) | 0; drag.preferred = Number(event.c) | 0; drag.action = choose_action(drag.actions, drag.preferred); send_target_status(drag); return drag }
  const on_target_finish = (event) => {
    const drag = drags.get(event.a); if (drag === undefined) return null; if (drag.kind !== 'x-source') return cleanup(drag, 'finished'); const accepted = drag.accepted && drag.action !== DND_ACTIONS.NONE; send_finished(drag, accepted, drag.action); return cleanup(drag, accepted ? 'finished' : 'cancelled') }
  const handle_send = (event) => {
    if (event.type !== EVENT_TYPES.DATA_SEND) return false; const drag = drags.get(event.a); if (drag === undefined || drag.kind !== 'x-source') return false; runs.start({ atom: 'XdndSelection', supplyKind: 'data' }, 'data', atom(x_target_for(event.text)), event.b); return true }
  const start_drag = (event) => {
    if (drags.has(event.a)) cleanup(drags.get(event.a), 'replaced'); const drag = create_outgoing_drag(event, state.input?.pointer); if (drag.icon >= 0) fire('dnd_icon', drag.id, drag.icon); drags.set(event.a, drag); return drag }
  const cancel_drag = (event) => {
    const drag = drags.get(event.a); if (drag === undefined) return null; if (drag.kind === 'x-source') send_finished(drag, false, DND_ACTIONS.NONE)
    else fire('dnd_cancelled', drag.id); return cleanup(drag, 'cancelled') }
  const HANDLERS = {
    [EVENT_TYPES.DRAG_START]: start_drag,
    [EVENT_TYPES.DRAG_ENTER]: drag_motion, [EVENT_TYPES.DRAG_MOTION]: drag_motion,
    [EVENT_TYPES.DRAG_LEAVE]: on_drag_leave, [EVENT_TYPES.DRAG_DROP]: drag_drop,
    [EVENT_TYPES.DRAG_ACCEPT]: on_accept, [EVENT_TYPES.DRAG_TARGET_ACTIONS]: on_target_actions,
    [EVENT_TYPES.DRAG_TARGET_FINISH]: on_target_finish, [EVENT_TYPES.DRAG_FINISH]: on_drag_finish,
    [EVENT_TYPES.DRAG_CANCELLED]: cancel_drag, }
  const handle = (event) => {
    if (handle_send(event)) return true; const handler = HANDLERS[event.type]; return handler === undefined ? null : handler(event) }
  const sync = async () => {
    await read.pump(); property.pump(); await runs.pump(); await supplier.pump(); drain_x_source(); drain_x_inbox() }
  const stop = async () => {
    await read.clear(); supplier.clear(); property.clear(); runs.clear(); drags.clear(); incomingWindows.clear() }
  return {
    handle, handle_send, sync, stop, drags,
    incoming_for: (windowId) => {
      const id = incomingWindows.get(windowId); return id === undefined ? null : drags.get(id) ?? null },
    state_of: () => ({ drags: drags.size, active: active_drag()?.id ?? null }), } }

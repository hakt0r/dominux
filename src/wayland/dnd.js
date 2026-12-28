// dnd — wl_data_device.start_drag state machine and the XDND bridge.

import * as x11 from 'rt:x11/server/selections.js'
import { load_shim } from '../backend/shim.js'
import { pointer_window } from '../server/input/hit.js'
import { DND_ACTIONS, EVENT_TYPES } from './events.js'
import { x_target_for } from './mimes.js'
import { EMPTY, create_supply_queue, create_x_run_pump } from './xfer.js'
import { drain_source_client, drain_target_client } from './dnd_inbox.js'
import { choose_action, create_incoming_drag, create_outgoing_drag } from './dnd_model.js'
import { create_drag_selection_reader } from './dnd_selection.js'
import {
  action_atom_id,
  action_of_atom,
  ensure_xdnd_source,
  enter_data,
  has_xdnd_aware,
  pack_position,
  reset_xdnd_owner,
  send_xdnd,
} from './xdnd.js'

const the_error = (error) => error
const the_null = () => null
const noop = () => {}
const ACTIVE_STATES = new Set(['started', 'dragging', 'dropping'])

export const create_dnd_bridge = (state, host = {}, options = {}) => {
  const drags = new Map()
  const incomingWindows = new Map()
  const now = options.now ?? (() => state.time ?? Date.now())
  const io = options.io ?? null
  let loading = null
  let nextDrag = 1

  const atom = (name) => state.atoms.intern(name)
  const has = (name) => typeof host?.has === 'function' && host.has(name)
  const call = (name, ...args) => Promise.resolve(host?.call?.(name, ...args)).then(Number).catch(the_error)
  const fire = (name, ...args) => {
    const result = host?.call?.(name, ...args)
    if (result !== null && typeof result?.catch === 'function') result.catch(noop)
    return result
  }
  const io_of = () => {
    if (io !== null) return Promise.resolve(io)
    if (loading === null) loading = load_shim().catch(the_null)
    return loading
  }

  const supplier = create_supply_queue({ io_of, call, has })
  const drag_selection = create_drag_selection_reader({ state, now, atom, call, drags, io_of })

  const finish_run = (request, data) => {
    supplier.queue(request.token, data ?? EMPTY, 'data')
    return null
  }
  const empty_run = (request, _kind, token) => {
    supplier.queue(token, EMPTY, 'data')
    return null
  }
  const runs = create_x_run_pump({ state, selections: x11, now, atom, on_finish: finish_run, on_empty: empty_run })

  const active_drag = () => {
    let found = null
    for (const drag of drags.values()) if (ACTIVE_STATES.has(drag.state)) found = drag
    return found
  }

  const surface_for_window = (windowId) => {
    const surfaces = state.waylandSurfaces
    if (!(surfaces instanceof Map)) return null
    for (const entry of surfaces.values()) {
      const id = entry.window?.id ?? entry.window
      if (id === windowId) return entry.id
    }
    return null
  }

  const target_at_pointer = () => {
    const window = pointer_window(state)
    if (window === null || window === undefined || window.mapped === false) return null
    if (state.waylandClient !== undefined && window.owner === state.waylandClient.id) {
      const surface = surface_for_window(window.id)
      return surface === null ? null : { kind: 'wayland', surface }
    }
    return has_xdnd_aware(state, window) ? { kind: 'x', window } : null
  }

  const leave_target = (drag) => {
    const target = drag.target
    if (target === null || target === undefined) return null
    if (target.kind === 'x') {
      const source = ensure_xdnd_source(state).window.id
      send_xdnd(state, target.window.id, 'XdndLeave', [source, 0, 0, 0, 0])
    } else {
      fire('dnd_target_leave', drag.id)
    }
    drag.target = null
    drag.entered = false
    return null
  }

  const send_position = (drag, target, x, y) => {
    const same = drag.target !== null && drag.target !== undefined &&
      drag.target.kind === target.kind &&
      (target.kind === 'x' ? drag.target.window.id === target.window.id : drag.target.surface === target.surface)
    if (!same) {
      leave_target(drag)
      drag.target = target
      if (target.kind === 'x') {
        const source = ensure_xdnd_source(state).window.id
        send_xdnd(state, target.window.id, 'XdndEnter', enter_data(state, source, drag.mimes))
        drag.entered = true
      } else {
        drag.entered = true
        fire('dnd_target_enter', drag.id, target.surface, x, y)
        return drag
      }
    }
    if (target.kind === 'x') {
      const source = ensure_xdnd_source(state).window.id
      const action = choose_action(drag.actions, drag.preferred)
      send_xdnd(state, target.window.id, 'XdndPosition', [
        source, 0, pack_position(x, y), now() | 0, action_atom_id(state, action),
      ])
    } else {
      fire('dnd_target_motion', drag.id, x, y)
    }
    drag.x = x
    drag.y = y
    drag.action = choose_action(drag.actions, drag.preferred)
    return drag
  }

  const cleanup = (drag, flag) => {
    drag.state = flag
    incomingWindows.forEach((id, window) => { if (id === drag.id) incomingWindows.delete(window) })
    if (drag.kind === 'wayland-source' && ![...drags.values()].some((entry) =>
      entry !== drag && entry.kind === 'wayland-source' && ACTIVE_STATES.has(entry.state))) {
      reset_xdnd_owner(state)
    }
    return drag
  }

  const start_outgoing = (event) => {
    const drag = create_outgoing_drag(event, state.input?.pointer)
    drags.set(drag.id, drag)
    if (drag.icon >= 0) fire('dnd_icon', drag.id, drag.icon)
    return drag
  }

  const handle_status = (drag, message) => {
    if (drag.target?.kind !== 'x' || message.data[0] !== drag.target.window.id) return null
    const accepted = (message.data[1] & 1) !== 0
    const action = action_of_atom(state, message.data[4])
    drag.accepted = accepted
    drag.acceptedAction = accepted ? action || drag.action : DND_ACTIONS.NONE
    if (accepted) fire('dnd_source_action', drag.id, drag.acceptedAction)
    else fire('dnd_source_action', drag.id, DND_ACTIONS.NONE)
    return drag
  }

  const handle_finished = (drag, message) => {
    if (drag.target?.kind !== 'x' || message.data[0] !== drag.target.window.id) return null
    const accepted = (message.data[1] & 1) !== 0
    const action = action_of_atom(state, message.data[2]) || drag.acceptedAction
    if (accepted && action !== DND_ACTIONS.NONE) fire('dnd_finished', drag.id, action)
    else fire('dnd_cancelled', drag.id)
    cleanup(drag, accepted ? 'finished' : 'cancelled')
    return drag
  }

  const drain_x_inbox = () => {
    const drag_for = (windowId) => drags.get(incomingWindows.get(windowId)) ?? null
    drain_target_client(state, {
      surface_for_window,
      create_drag: (message, surface) => {
        const drag = create_incoming_drag(nextDrag++, message, surface)
        drags.set(drag.id, drag)
        incomingWindows.set(drag.destWindow, drag.id)
        return drag
      },
      drag_for_window: drag_for,
      fire,
      cleanup,
    })
  }

  const drain_x_source = () => {
    const drag_for = (windowId) => [...drags.values()].reverse().find((entry) =>
      entry.kind === 'wayland-source' && entry.target?.kind === 'x' && entry.target.window.id === windowId) ?? null
    drain_source_client(state, {
      request: drag_selection.request,
      status: (message) => {
        const drag = drag_for(message.data[0])
        if (drag !== null) handle_status(drag, message)
      },
      finished: (message) => {
        const drag = drag_for(message.data[0])
        if (drag !== null) handle_finished(drag, message)
      },
    })
  }

  const drag_motion = (event) => {
    const drag = drags.get(event.a) ?? active_drag()
    if (drag === null || drag.kind !== 'wayland-source') return null
    if (event.b >= 0) return send_position(drag, { kind: 'wayland', surface: event.b }, event.c, event.d)
    const target = target_at_pointer()
    if (target === null) return leave_target(drag)
    return send_position(drag, target, event.c, event.d)
  }

  const drag_drop = (event) => {
    const drag = drags.get(event.a) ?? active_drag()
    if (drag === null) return null
    if (drag.kind === 'x-source') {
      drag.state = 'dropping'
      fire('dnd_target_drop', drag.id)
      return drag
    }
    const target = event.b >= 0
      ? { kind: 'wayland', surface: event.b }
      : (drag.target ?? target_at_pointer())
    if (target === null) {
      fire('dnd_cancelled', drag.id)
      return cleanup(drag, 'cancelled')
    }
    if (drag.target === null || drag.target?.kind !== target.kind ||
        (target.kind === 'x' ? drag.target.window.id !== target.window.id : drag.target.surface !== target.surface)) {
      send_position(drag, target, event.c, event.d)
    }
    drag.state = 'dropping'
    if (target.kind === 'x') {
      const source = ensure_xdnd_source(state).window.id
      send_xdnd(state, target.window.id, 'XdndDrop', [source, 0, now() | 0, 0, 0])
    } else {
      fire('dnd_target_drop', drag.id)
    }
    fire('dnd_source_drop_performed', drag.id)
    return drag
  }

  const on_drag_leave = (event) => {
    const drag = drags.get(event.a) ?? active_drag()
    if (drag === null) return null
    if (drag.kind === 'x-source') {
      fire('dnd_target_leave', drag.id)
      return cleanup(drag, 'left')
    }
    return leave_target(drag)
  }

  const on_drag_finish = (event) => {
    const drag = drags.get(event.a)
    if (drag === undefined) return null
    if (drag.kind === 'x-source') {
      const accepted = (Number(event.b) || drag.action) !== 0
      drag.action = Number(event.b) || drag.action
      send_xdnd(state, drag.sourceWindow, 'XdndFinished', [
        drag.destWindow, accepted ? 1 : 0, action_atom_id(state, drag.action),
      ])
      return cleanup(drag, accepted ? 'finished' : 'cancelled')
    }
    if ((Number(event.b) & 0xff) !== 0) fire('dnd_finished', drag.id, Number(event.b))
    else fire('dnd_cancelled', drag.id)
    return cleanup(drag, (Number(event.b) & 0xff) !== 0 ? 'finished' : 'cancelled')
  }

  const send_target_status = (drag) => {
    if (drag.kind !== 'x-source') return null
    send_xdnd(state, drag.sourceWindow, 'XdndStatus', [
      drag.destWindow, drag.accepted ? 3 : 2, 0, 0, action_atom_id(state, drag.action),
    ])
    return null
  }

  const on_accept = (event) => {
    const drag = drags.get(event.a)
    if (drag === undefined) return null
    drag.accepted = true
    if (Number.isFinite(Number(event.c)) && Number(event.c) > 0) drag.actions = Number(event.c)
    if (event.text) drag.acceptedMime = event.text
    if (drag.kind === 'x-source' && drag.action === DND_ACTIONS.NONE) drag.action = choose_action(drag.actions, drag.preferred)
    send_target_status(drag)
    return drag
  }

  const on_target_actions = (event) => {
    const drag = drags.get(event.a)
    if (drag === undefined) return null
    drag.actions = Number(event.b) | 0
    drag.preferred = Number(event.c) | 0
    drag.action = choose_action(drag.actions, drag.preferred)
    send_target_status(drag)
    return drag
  }

  const on_target_finish = (event) => {
    const drag = drags.get(event.a)
    if (drag === undefined) return null
    if (drag.kind === 'x-source') {
      const accepted = drag.accepted && drag.action !== DND_ACTIONS.NONE
      send_xdnd(state, drag.sourceWindow, 'XdndFinished', [
        drag.destWindow, accepted ? 1 : 0, action_atom_id(state, drag.action),
      ])
      return cleanup(drag, accepted ? 'finished' : 'cancelled')
    }
    return cleanup(drag, 'finished')
  }

  const on_start = (event) => {
    if (drags.has(event.a)) cleanup(drags.get(event.a), 'replaced')
    return start_outgoing(event)
  }

  const handle_send = (event) => {
    if (event.type !== EVENT_TYPES.DATA_SEND) return false
    const drag = drags.get(event.a)
    if (drag === undefined || drag.kind !== 'x-source') return false
    runs.start({ atom: 'XdndSelection', supplyKind: 'data' }, 'data', atom(x_target_for(event.text)), event.b)
    return true
  }

  const handle = (event) => {
    if (handle_send(event)) return true
    switch (event.type) {
      case EVENT_TYPES.DRAG_START: return on_start(event)
      case EVENT_TYPES.DRAG_ENTER: return drag_motion(event)
      case EVENT_TYPES.DRAG_MOTION: return drag_motion(event)
      case EVENT_TYPES.DRAG_LEAVE: return on_drag_leave(event)
      case EVENT_TYPES.DRAG_DROP: return drag_drop(event)
      case EVENT_TYPES.DRAG_ACCEPT: return on_accept(event)
      case EVENT_TYPES.DRAG_TARGET_ACTIONS: return on_target_actions(event)
      case EVENT_TYPES.DRAG_TARGET_FINISH: return on_target_finish(event)
      case EVENT_TYPES.DRAG_FINISH: return on_drag_finish(event)
      case EVENT_TYPES.DRAG_CANCELLED: {
        const drag = drags.get(event.a)
        if (drag === undefined) return null
        if (drag.kind === 'x-source') {
          send_xdnd(state, drag.sourceWindow, 'XdndFinished', [drag.destWindow, 0, action_atom_id(state, DND_ACTIONS.NONE)])
        } else {
          fire('dnd_cancelled', drag.id)
        }
        return cleanup(drag, 'cancelled')
      }
      default: return null
    }
  }

  const sync = async () => {
    await drag_selection.read.pump()
    drag_selection.property.pump()
    await runs.pump()
    await supplier.pump()
    drain_x_source()
    drain_x_inbox()
  }

  const stop = async () => {
    await drag_selection.read.clear()
    supplier.clear()
    drag_selection.property.clear()
    runs.clear()
    drags.clear()
    incomingWindows.clear()
  }

  return {
    handle,
    handle_send,
    sync,
    stop,
    drags,
    incoming_for: (windowId) => {
      const id = incomingWindows.get(windowId)
      return id === undefined ? null : drags.get(id) ?? null
    },
    state_of: () => ({ drags: drags.size, active: active_drag()?.id ?? null }),
  }
}

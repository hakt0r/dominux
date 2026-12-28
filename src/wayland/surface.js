import { the_error } from '../async.js'
import { absolute_position } from 'rt:x11/server/windows.js'
import { drop_buffer, drop_plane } from './dmabuf.js'
import { EVENT_TYPES } from './events.js'
import { create_frame_clock } from './frames.js'
import { apply_wayland_cursor, forget_cursor_surface } from './cursor.js'
import { apply_icon_name_event, handle_icon_event } from './icon.js'
import { surface_scale_for } from './outputs.js'
import { commit_buffer, drop_source } from './paint.js'
import { create_popup, finish_popup, reposition_popup } from './popup.js'
import { enter_input_popup, enter_subsurface, place_subsurface } from './roles.js'
import { logical_to_pixels, session_scale } from './scale.js'
import { forget_surface_focus } from './seat.js'
import { apply_hints, apply_surface_action, apply_toplevel, sync_surface } from './xdg.js'
import {
  apply_input_region,
  apply_opaque_region,
  apply_title,
  create_window_for,
  destroy_entry_window,
  map_direct,
  wayland_client,
} from './window.js'
export { open_commands } from './host.js'
export { apply_app_id, apply_size_hints } from './window.js'
export { apply_title }
export { output_scale, session_scale } from './scale.js'
export { output_update } from './outputs.js'

const positive = (value) => (Number.isFinite(value) && value > 0 ? Math.trunc(value) : null)
const entry_for = (surfaces, state, id) => {
  let entry = surfaces.get(id)
  if (entry === undefined) {
    entry = {
      id,
      client: wayland_client(state),
      window: null,
      buffer: null,
      size: null,
      toplevel: false,
      promoted: false,
      shown: false,
      closed: false,
      kind: 'plain',
      cursor: false,
      hotspot: null,
      parent: null,
      x: 0,
      y: 0,
      canvas: null,
      decorated: false,
      plane: null,
      source: null,
      bufferScale: 1,
      bufferTransform: 0,
      viewport: { source: null, destination: null },
      damage: [],
      damageBuffer: [],
      regions: { input: [], opaque: [], inputDirty: false, opaqueDirty: false },
      hints: {},
      geometry: null,
      parentSurface: null,
      outputs: new Set(),
      lastScale: null,
      offset: { x: 0, y: 0 },
      grab: null,
      ackedSerial: null,
      icon: null,
      sync: null,
      releaseDeferred: false,
    }
    surfaces.set(id, entry)
  }
  return entry
}
const live_window = (state, entry) => {
  if (entry?.window === null || entry?.window === undefined) return null
  if (typeof entry.window === 'object') {
    return typeof entry.window.id !== 'number' ? entry.window : state.resources?.get?.(entry.window.id) ?? entry.window
  }
  return state.resources?.get?.(entry.window) ?? null
}
const event_scale = (
  state,
  entry,
) => (entry.outputs instanceof Set && entry.outputs.size > 0 ? surface_scale_for(state, entry) : session_scale(state))
const scaled_rects = (rects, scale) =>
  rects.map((box) => ({
    x: logical_to_pixels(box.x, scale),
    y: logical_to_pixels(box.y, scale),
    width: Math.max(1, logical_to_pixels(box.width, scale)),
    height: Math.max(1, logical_to_pixels(box.height, scale)),
  }))
const enter_ime_popup = (state, entry) => {
  enter_input_popup(entry)
  const window = create_window_for(state, entry)
  if (window === null) return null
  window.attributes.overrideRedirect = true
  map_direct(state, window)
  return null
}
const place_ime_popup = (state, surfaces, event) => {
  const bridge = state.waylandTextInput ?? null
  const popup = bridge?.popups?.get(event.a) ?? null
  if (popup === null) return null
  const entry = surfaces.get(popup.surface)
  if (entry === undefined || entry.window === null) return null
  const window = state.resources?.get?.(entry.window.id) ?? entry.window
  if (window === null || window === undefined) return null
  const input = bridge.inputs.get(bridge.active_input())
  const parent = input?.surface === null || input?.surface === undefined ? null : surfaces.get(input.surface) ?? null
  const parentWindow = parent?.window === null || parent?.window === undefined
    ? null
    : state.resources?.get?.(parent.window.id) ?? parent.window
  const origin = parentWindow === null ? { x: 0, y: 0 } : absolute_position(state, parentWindow)
  const scale = parent === null ? session_scale(state) : event_scale(state, parent)
  window.x = origin.x + logical_to_pixels(event.b, scale)
  window.y = origin.y + logical_to_pixels(event.c + event.height, scale)
  return null
}
const forget_buffer = (state, surfaces, buffer) => {
  for (const entry of surfaces.values()) {
    if (entry.buffer?.id === buffer) entry.buffer = null
    if (entry.plane?.buffer === buffer) entry.plane = null
  }
  drop_buffer(state, buffer)
  return null
}
const remove_surface = (state, surfaces, frames, id) => {
  const entry = surfaces.get(id)
  if (entry === undefined) return null
  surfaces.delete(id)
  frames.forget(id)
  forget_cursor_surface(state, id)
  if (entry.window !== null) destroy_entry_window(state, entry)
  drop_plane(state, entry)
  drop_source(state, entry)
  forget_surface_focus(state, id)
  entry.buffer = null
  return null
}
const apply_regions_and_damage = (state, entry, scale) => {
  const window = live_window(state, entry)
  if (window !== null) {
    if (entry.regions.inputDirty) {
      apply_input_region(state, window, scaled_rects(entry.regions.input, scale))
      entry.regions.inputDirty = false
    }
    if (entry.regions.opaqueDirty) {
      apply_opaque_region(state, window, scaled_rects(entry.regions.opaque, scale))
      entry.regions.opaqueDirty = false
    }
  }
  entry.damage.length = 0
  entry.damageBuffer.length = 0
}
const viewport_source = (
  event,
) => (event.b < 0 || event.c < 0 ? null : { x: event.b, y: event.c, width: event.width, height: event.height })
const viewport_destination = (event) => (event.b < 0 || event.c < 0 ? null : { width: event.b, height: event.c })
const apply_size_event = (state, entry, widthKey, heightKey, width, height) => {
  entry.hints = { ...entry.hints, [widthKey]: positive(width), [heightKey]: positive(height) }
  apply_hints(state, entry, live_window(state, entry))
  return null
}
const region_of = (entry, kind) => (kind === 1 ? entry.regions.opaque : entry.regions.input)
const commit_surface = async (state, surfaces, frames, entry, commands, event) => {
  if (entry.cursor) {
    if (event.b > 0) {
      await apply_wayland_cursor(state, entry, commands, event).catch(the_error)
      await Promise.resolve(commands.release_buffer?.(event.b)).catch(the_error)
    }
    entry.damage.length = 0
    entry.damageBuffer.length = 0
    return frames.commit(entry.id)
  }
  const scale = event_scale(state, entry)
  const painted = await commit_buffer(state, surfaces, entry, commands, event)
  apply_regions_and_damage(state, entry, scale)
  if (painted !== null && painted.deferred) return frames.commit(entry.id, painted.buffer)
  if (painted !== null && painted.buffer > 0) {
    await Promise.resolve(commands.release_buffer?.(painted.buffer)).catch(the_error)
  }
  return frames.commit(entry.id)
}
const sync_point = (event) => (BigInt(event.width >>> 0) << 32n) | BigInt(event.d >>> 0)
export const create_surface_mapper = (state, commands) => {
  const surfaces = new Map()
  const frames = create_frame_clock(state, commands)
  const entry = (id) => entry_for(surfaces, state, id)
  const simple = {
    [EVENT_TYPES.BUFFER]: (item, event) => {
      item.buffer = { id: event.b, width: event.width, height: event.height }
    },
    [EVENT_TYPES.POPUP_GRAB]: (item, event) => {
      item.grab = { seat: event.b }
    },
    [EVENT_TYPES.BUFFER_SCALE]: (item, event) => {
      item.bufferScale = event.b > 0 ? event.b : 1
    },
    [EVENT_TYPES.BUFFER_TRANSFORM]: (item, event) => {
      item.bufferTransform = event.b >= 0 && event.b <= 7 ? event.b : 0
    },
    [EVENT_TYPES.SURFACE_OFFSET]: (item, event) => {
      item.offset = { x: event.b, y: event.c }
    },
    [EVENT_TYPES.VIEWPORT_SOURCE]: (item, event) => {
      item.viewport = { ...item.viewport, source: viewport_source(event) }
    },
    [EVENT_TYPES.VIEWPORT_DEST]: (item, event) => {
      item.viewport = { ...item.viewport, destination: viewport_destination(event) }
    },
    [EVENT_TYPES.DAMAGE]: (item, event) => {
      item.damage.push({ x: event.b, y: event.c, width: event.width, height: event.height })
    },
    [EVENT_TYPES.DAMAGE_BUFFER]: (item, event) => {
      item.damageBuffer.push({ x: event.b, y: event.c, width: event.width, height: event.height })
    },
    [EVENT_TYPES.REGION_RESET]: (item, event) => {
      region_of(item, event.b).length = 0
      if (event.b === 1) item.regions.opaqueDirty = true
      else item.regions.inputDirty = true
    },
    [EVENT_TYPES.REGION_RECT]: (item, event) => {
      region_of(item, event.b).push({ x: event.c, y: event.d, width: event.width, height: event.height })
    },
    [EVENT_TYPES.SET_PARENT]: (item, event) => {
      item.parentSurface = event.b >= 0 ? event.b : null
    },
    [EVENT_TYPES.WINDOW_GEOMETRY]: (item, event) => {
      item.geometry = { x: event.b, y: event.c, width: event.width, height: event.height }
    },
    [EVENT_TYPES.ACK_CONFIGURE]: (item, event) => {
      item.ackedSerial = event.b
    },
    [EVENT_TYPES.SYNC_ACQUIRE]: (item, event) => {
      item.sync = { ...(item.sync ?? {}), acquire: { buffer: event.b, timeline: event.c, point: sync_point(event) } }
    },
    [EVENT_TYPES.SYNC_RELEASE]: (item, event) => {
      item.sync = { ...(item.sync ?? {}), release: { buffer: event.b, timeline: event.c, point: sync_point(event) } }
    },
  }
  const handlers = {
    [EVENT_TYPES.SURFACE_NEW]: (event) => create_window_for(state, entry(event.a)),
    [EVENT_TYPES.SURFACE_DEL]: (event) => remove_surface(state, surfaces, frames, event.a),
    [EVENT_TYPES.TOPLEVEL]: (event) => apply_toplevel(state, entry(event.a), event.text),
    [EVENT_TYPES.TITLE]: (event) => (apply_title(state, entry(event.a).window, event.text), null),
    [EVENT_TYPES.COMMIT]: (event) => commit_surface(state, surfaces, frames, entry(event.a), commands, event),
    [EVENT_TYPES.BUFFER_GONE]: (event) => forget_buffer(state, surfaces, event.a),
    [EVENT_TYPES.FRAME]: (event) => frames.request(event.a, event.b),
    [EVENT_TYPES.PRESENTATION]: (event) => frames.feedback(event.a, event.b),
    [EVENT_TYPES.TOPLEVEL_ICON]: (event) => handle_icon_event(state, entry(event.a), commands, event),
    [EVENT_TYPES.TOPLEVEL_ICON_NAME]: (event) => apply_icon_name_event(state, entry(event.a), event),
    [EVENT_TYPES.INPUT_POPUP]: (event) => enter_ime_popup(state, entry(event.b)),
    [EVENT_TYPES.INPUT_POPUP_RECT]: (event) => place_ime_popup(state, surfaces, event),
    [EVENT_TYPES.SUBSURFACE]: (event) => enter_subsurface(state, entry(event.a), entry(event.b)),
    [EVENT_TYPES.SUBSURFACE_PLACE]: (event) => place_subsurface(entry(event.a), event.c, event.d),
    [EVENT_TYPES.POPUP]: (event) => create_popup(state, surfaces, entry(event.a), entry(event.b), event),
    [EVENT_TYPES.POPUP_DONE]: (event) => finish_popup(state, surfaces, frames, commands, surfaces.get(event.a)),
    [EVENT_TYPES.POPUP_REPOSITION]: (event) =>
      reposition_popup(state, surfaces, surfaces.get(event.a), event.c, event.d),
    [EVENT_TYPES.CURSOR]: (event) => {
      const item = entry(event.a)
      item.cursor = true
      item.hotspot = { x: event.c, y: event.d }
      item.kind = 'cursor'
      if (item.window !== null) destroy_entry_window(state, item)
      return null
    },
    [EVENT_TYPES.MIN_SIZE]: (event) =>
      apply_size_event(state, entry(event.a), 'minWidth', 'minHeight', event.b, event.c),
    [EVENT_TYPES.MAX_SIZE]: (event) =>
      apply_size_event(state, entry(event.a), 'maxWidth', 'maxHeight', event.b, event.c),
    [EVENT_TYPES.WINDOW_ACTION]: (event) => apply_surface_action(state, entry(event.a), event.b, event.c),
  }
  const handle = (event) => {
    const handler = simple[event.type]
    if (handler !== undefined) {
      handler(entry(event.a), event)
      return null
    }
    const next = handlers[event.type]
    return next === undefined ? null : next(event)
  }
  const sync = async (target = state) => {
    const scale = session_scale(target)
    for (const item of [...surfaces.values()]) await sync_surface(target, surfaces, frames, commands, scale, item)
  }
  return { surfaces, handle, sync, present: () => frames.present(), frames }
}

// core/windows — the window tree, attributes, mapping and geometry requests.

import { CORE, ERROR, EVENT_MASK, STACK_MODE, VISIBILITY } from 'rt:x11/server/protocol/opcodes.js'
import { depth_of_visual } from '../state.js'
import { circulate_request_event, configure_request_event, visibility_event } from 'rt:x11/server/protocol/events.js'
import { client_owns, free_resource } from '../resources.js'
import * as windows from '../windows.js'
import {
  client_mask,
  deliver_masked,
  notify_circulate,
  notify_configure,
  notify_create,
  notify_destroy,
  notify_map,
  notify_reparent,
  notify_unmap,
  request_map,
} from '../events.js'
import {
  free_window_damage,
  free_window_pixmap,
  has_redirect,
  read_cw_values,
  signed16,
} from './helpers.js'
import { drawable_destroy, notify_mapped, window_background } from '../drawables.js'
import { clear_owner_of } from '../selections.js'
import { sync_pointer_cursor } from '../input.js'
import { notify_configure as notify_present_configure } from '../present.js'

const CONFIGURE = { X: 1, Y: 2, Width: 4, Height: 8, Border: 16, Sibling: 32, StackMode: 64 }

const notify_visibility = (state, window) =>
  deliver_masked(state, window, EVENT_MASK.VisibilityChange, (client, seq) =>
    visibility_event(seq, { window: window.id, state: VISIBILITY.Unobscured }, client.little))

const background_defined = (values) =>
  values.backgroundPixel !== undefined || (values.backgroundPixmap !== undefined && values.backgroundPixmap > 1)

const expose_mapped_descendants = (state, window) => {
  for (const child of window.children) {
    const record = state.resources.get(child)
    if (record === undefined || record === null || record.mapped !== true) continue
    notify_mapped(state, record)
    expose_mapped_descendants(state, record)
  }
}

const create_window = (ctx) => {
  const { state, client, req } = ctx
  const r = req.r
  const wid = r.u32()
  const parentId = r.u32()
  const x = r.i16()
  const y = r.i16()
  const width = r.u16()
  const height = r.u16()
  const borderWidth = r.u16()
  const windowClass = r.u16()
  const visual = r.u32()
  const mask = r.u32()
  const parent = ctx.res(parentId, 'window')
  if (parent === null) return ctx.error(ERROR.Window, parentId)
  if (!client_owns(client, wid)) return ctx.error(ERROR.IDChoice, wid)
  if (state.resources.has(wid)) return ctx.error(ERROR.IDChoice, wid)
  const values = read_cw_values(r, mask)
  const eventMask = values.eventMask ?? 0
  delete values.eventMask
  if (values.backgroundPixmap !== undefined || values.backgroundPixel !== undefined) values.backgroundNone = !background_defined(values)
  const windowVisual = visual === 0 ? parent.visual : visual
  const depth = depth_of_visual(state, windowVisual)
  if (depth === null) return ctx.error(ERROR.Match, wid)
  const window = windows.create_window(state, client, parent, wid, {
    x, y, width, height, borderWidth,
    depth,
    windowClass: windowClass === 0 ? parent.class : windowClass,
    visual: windowVisual,
    attributes: values,
  })
  if (eventMask !== 0) windows.set_event_mask(window, client, eventMask)
  window_background(state, window)
  notify_create(state, parent, window)
  if (values.cursor !== undefined) sync_pointer_cursor(state)
  return null
}

const change_window_attributes = (ctx) => {
  const r = ctx.req.r
  const windowId = r.u32()
  const mask = r.u32()
  const window = ctx.res(windowId, 'window')
  if (window === null) return ctx.error(ERROR.Window, windowId)
  const values = read_cw_values(r, mask)
  if (values.colormap !== undefined && values.colormap !== 0 && ctx.res(values.colormap, 'colormap') === null)
    return ctx.error(ERROR.Colormap, values.colormap)
  if (values.cursor !== undefined && values.cursor !== 0 && ctx.res(values.cursor, 'cursor') === null)
    return ctx.error(ERROR.Cursor, values.cursor)
  if (values.backgroundPixmap !== undefined && values.backgroundPixmap > 1 && ctx.res(values.backgroundPixmap, 'pixmap') === null)
    return ctx.error(ERROR.Pixmap, values.backgroundPixmap)
  if (values.borderPixmap !== undefined && values.borderPixmap > 1 && ctx.res(values.borderPixmap, 'pixmap') === null)
    return ctx.error(ERROR.Pixmap, values.borderPixmap)
  if (values.eventMask !== undefined) {
    windows.set_event_mask(window, ctx.client, values.eventMask)
    delete values.eventMask
  }
  if (values.backgroundPixmap !== undefined || values.backgroundPixel !== undefined) values.backgroundNone = !background_defined(values)
  const previousPixel = window.attributes.backgroundPixel
  const previousPixmap = window.attributes.backgroundPixmap
  Object.assign(window.attributes, values)
  const backgroundChanged = previousPixel !== window.attributes.backgroundPixel ||
    previousPixmap !== window.attributes.backgroundPixmap
  if ((values.backgroundPixmap !== undefined || values.backgroundPixel !== undefined) && backgroundChanged) {
    window_background(ctx.state, window)
  }
  if (values.cursor !== undefined) sync_pointer_cursor(ctx.state)
  return null
}

const get_window_attributes = (ctx) => {
  const windowId = ctx.req.r.u32()
  const window = ctx.res(windowId, 'window')
  if (window === null) return ctx.error(ERROR.Window, windowId)
  const a = window.attributes
  let all = 0
  for (const mask of a.eventMasks.values()) all |= mask
  const your = client_mask(window, ctx.client)
  return ctx.reply(a.backingStore, (w) => {
    w.u32(window.visual)
    w.u16(window.class)
    w.u8(a.bitGravity).u8(a.winGravity)
    w.u32(a.backingPlanes).u32(a.backingPixel)
    w.u8(a.saveUnder ? 1 : 0)
    w.u8(windows.is_viewable(ctx.state, window) ? 1 : 0)
    w.u8(windows.map_state(ctx.state, window)).u8(a.overrideRedirect ? 1 : 0)
    w.u32(a.colormap).u32(all >>> 0).u32(your >>> 0)
    w.u16(a.dontPropagate).pad(2)
  })
}

const free_window = (state, window) => {
  clear_owner_of(state, window.id)
  for (const child of [...window.children]) {
    const record = state.resources.get(child)
    if (record !== undefined) free_window(state, record)
  }
  notify_destroy(state, window)
  free_window_damage(state, window.id)
  free_window_pixmap(state, window)
  drawable_destroy(state, window)
  const parent = state.resources.get(window.parent)
  if (parent !== undefined && parent !== null) parent.children = parent.children.filter((id) => id !== window.id)
  free_resource(state, window.id)
}

const destroy_window = (ctx) => {
  const { state } = ctx
  const id = ctx.req.r.u32()
  const window = ctx.res(id, 'window')
  if (window === null) return ctx.error(ERROR.Window, id)
  if (id === state.screen.root) return ctx.error(ERROR.Value, id)
  free_window(state, window)
  return null
}

const destroy_subwindows = (ctx) => {
  const { state } = ctx
  const id = ctx.req.r.u32()
  const window = ctx.res(id, 'window')
  if (window === null) return ctx.error(ERROR.Window, id)
  for (const child of [...window.children]) {
    const record = state.resources.get(child)
    if (record !== undefined) free_window(state, record)
  }
  return null
}

const is_descendant = (state, ancestorId, startId) => {
  let current = state.resources.get(startId)
  while (current !== undefined && current !== null) {
    if (current.id === ancestorId) return true
    if (current.parent === 0) return false
    current = state.resources.get(current.parent)
  }
  return false
}

const reparent_window = (ctx) => {
  const { state } = ctx
  const r = ctx.req.r
  const id = r.u32()
  const parentId = r.u32()
  const x = r.i16()
  const y = r.i16()
  const window = ctx.res(id, 'window')
  if (window === null) return ctx.error(ERROR.Window, id)
  const parent = ctx.res(parentId, 'window')
  if (parent === null) return ctx.error(ERROR.Window, parentId)
  if (is_descendant(state, id, parentId)) return ctx.error(ERROR.Match, id)
  const oldParent = state.resources.get(window.parent) ?? null
  windows.reparent(state, window, parent, x, y)
  window_background(state, window)
  notify_reparent(state, window, oldParent)
  return null
}

const map_window = (ctx) => {
  const { state } = ctx
  const id = ctx.req.r.u32()
  const window = ctx.res(id, 'window')
  if (window === null) return ctx.error(ERROR.Window, id)
  const parent = state.resources.get(window.parent)
  if (!window.attributes.overrideRedirect && has_redirect(state, parent, ctx.client)) {
    request_map(state, window)
    return null
  }
  windows.map_one(state, window)
  notify_map(state, window)
  window_background(state, window)
  notify_mapped(state, window)
  if (windows.is_viewable(state, window)) {
    expose_mapped_descendants(state, window)
    notify_visibility(state, window)
  }
  sync_pointer_cursor(state)
  return null
}

const map_subwindows = (ctx) => {
  const { state } = ctx
  const id = ctx.req.r.u32()
  const parent = ctx.res(id, 'window')
  if (parent === null) return ctx.error(ERROR.Window, id)
  for (const child of [...parent.children]) {
    const window = state.resources.get(child)
    if (window === undefined || window.mapped) continue
    windows.map_one(state, window)
    notify_map(state, window)
    window_background(state, window)
    notify_mapped(state, window)
    if (windows.is_viewable(state, window)) {
      expose_mapped_descendants(state, window)
      notify_visibility(state, window)
    }
  }
  sync_pointer_cursor(state)
  return null
}

const unmap_window = (ctx) => {
  const { state } = ctx
  const id = ctx.req.r.u32()
  const window = ctx.res(id, 'window')
  if (window === null) return ctx.error(ERROR.Window, id)
  windows.unmap_one(state, window)
  notify_unmap(state, window)
  return null
}

const unmap_subwindows = (ctx) => {
  const { state } = ctx
  const id = ctx.req.r.u32()
  const parent = ctx.res(id, 'window')
  if (parent === null) return ctx.error(ERROR.Window, id)
  for (const child of [...parent.children]) {
    const window = state.resources.get(child)
    if (window === undefined || !window.mapped) continue
    windows.unmap_one(state, window)
    notify_unmap(state, window)
  }
  return null
}

const read_configure = (r, mask) => {
  const values = {}
  if (mask & CONFIGURE.X) values.x = signed16(r.u32())
  if (mask & CONFIGURE.Y) values.y = signed16(r.u32())
  if (mask & CONFIGURE.Width) values.width = r.u32() & 0xffff
  if (mask & CONFIGURE.Height) values.height = r.u32() & 0xffff
  if (mask & CONFIGURE.Border) values.borderWidth = r.u32() & 0xffff
  if (mask & CONFIGURE.Sibling) values.sibling = r.u32()
  if (mask & CONFIGURE.StackMode) values.stackMode = r.u32() & 0xff
  return values
}

const configure_state = (state, window) => {
  const parent = state.resources.get(window.parent)
  return {
    x: window.x, y: window.y, width: window.width, height: window.height,
    borderWidth: window.borderWidth, order: parent?.children?.indexOf(window.id) ?? -1,
  }
}

const same_configure = (before, after) =>
  before.x === after.x && before.y === after.y && before.width === after.width &&
  before.height === after.height && before.borderWidth === after.borderWidth &&
  before.order === after.order

const configure_window = (ctx) => {
  const { state } = ctx
  const r = ctx.req.r
  const id = r.u32()
  const mask = r.u16()
  r.pad(2)
  const window = ctx.res(id, 'window')
  if (window === null) return ctx.error(ERROR.Window, id)
  const values = read_configure(r, mask)
  const parent = state.resources.get(window.parent)
  if (!window.attributes.overrideRedirect && has_redirect(state, parent, ctx.client)) {
    deliver_masked(state, parent, EVENT_MASK.SubstructureRedirect, (client, seq) =>
      configure_request_event(seq, {
        parent: parent.id,
        window: window.id,
        sibling: values.sibling ?? 0,
        x: values.x ?? window.x,
        y: values.y ?? window.y,
        width: values.width ?? window.width,
        height: values.height ?? window.height,
        border: values.borderWidth ?? window.borderWidth,
        valueMask: mask,
      }, client.little))
    return null
  }
  const before = configure_state(state, window)
  if (values.x !== undefined) window.x = values.x
  if (values.y !== undefined) window.y = values.y
  if (values.width !== undefined) window.width = values.width
  if (values.height !== undefined) window.height = values.height
  if (values.borderWidth !== undefined) window.borderWidth = values.borderWidth
  if (values.stackMode !== undefined) windows.restack(state, window, values.sibling ?? 0, values.stackMode)
  else if (values.sibling !== undefined) windows.restack(state, window, values.sibling, STACK_MODE.Above)
  if (same_configure(before, configure_state(state, window))) return null
  notify_configure(state, window)
  notify_present_configure(state, window)
  return null
}

const circulate_window = (ctx) => {
  const { state, req } = ctx
  const direction = req.data
  const id = req.r.u32()
  const window = ctx.res(id, 'window')
  if (window === null) return ctx.error(ERROR.Window, id)
  const parent = state.resources.get(window.parent)
  if (!window.attributes.overrideRedirect && has_redirect(state, parent, ctx.client)) {
    deliver_masked(state, parent, EVENT_MASK.SubstructureRedirect, (client, seq) =>
      circulate_request_event(seq, { parent: parent.id, window: window.id, place: direction }, client.little))
    return null
  }
  if (direction === 0) windows.raise_window(state, window)
  else windows.lower_window(state, window)
  notify_circulate(state, window, direction)
  return null
}

const get_geometry = (ctx) => {
  const { state } = ctx
  const id = ctx.req.r.u32()
  const drawable = ctx.res(id, 'drawable')
  if (drawable === null) return ctx.error(ERROR.Drawable, id)
  const isWindow = drawable.type === 'window'
  const root = isWindow ? windows.root_of(state, drawable) : null
  return ctx.reply(drawable.depth, (w) => {
    w.u32(root?.id ?? 0)
    w.i16(isWindow ? drawable.x : 0)
    w.i16(isWindow ? drawable.y : 0)
    w.u16(drawable.width).u16(drawable.height)
    w.u16(isWindow ? drawable.borderWidth : 0)
    w.pad(2)
  })
}

const query_tree = (ctx) => {
  const { state } = ctx
  const id = ctx.req.r.u32()
  const window = ctx.res(id, 'window')
  if (window === null) return ctx.error(ERROR.Window, id)
  const root = windows.root_of(state, window)
  const children = [...window.children]
  return ctx.reply(0, (w) => {
    w.u32(root?.id ?? 0)
    w.u32(window.parent)
    w.u16(children.length).pad(14)
    for (const child of children) w.u32(child)
  })
}

export const WINDOW_HANDLERS = {
  [CORE.CreateWindow]: create_window,
  [CORE.ChangeWindowAttributes]: change_window_attributes,
  [CORE.GetWindowAttributes]: get_window_attributes,
  [CORE.DestroyWindow]: destroy_window,
  [CORE.DestroySubwindows]: destroy_subwindows,
  [CORE.ReparentWindow]: reparent_window,
  [CORE.MapWindow]: map_window,
  [CORE.MapSubwindows]: map_subwindows,
  [CORE.UnmapWindow]: unmap_window,
  [CORE.UnmapSubwindows]: unmap_subwindows,
  [CORE.ConfigureWindow]: configure_window,
  [CORE.CirculateWindow]: circulate_window,
  [CORE.GetGeometry]: get_geometry,
  [CORE.QueryTree]: query_tree,
}


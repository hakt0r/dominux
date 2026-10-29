// GLX 1.4 — contexts, drawables, FBConfigs and swap-to-present.

import { GLX, GLX_DRAWABLE_TYPE, GLX_RENDER_TYPE_BIT, GLX_FBCONFIG, GLX_STRING } from '../protocol/glx.js'
import { queue_present } from '../server/present.js'

const SERVER_MAJOR = 1
const SERVER_MINOR = 4
const EXTENSIONS = 'GLX_ARB_create_context GLX_EXT_texture_from_pixmap GLX_MESA_query_renderer'
const DOUBLEBUFFER = 5
const RED_SIZE = 8
const GREEN_SIZE = 9
const BLUE_SIZE = 10
const ALPHA_SIZE = 11
const DEPTH_SIZE = 12
const PROPERTIES = [DOUBLEBUFFER, RED_SIZE, GREEN_SIZE, BLUE_SIZE, ALPHA_SIZE, DEPTH_SIZE]
const PROPERTY_VALUES = [1, 8, 8, 8, 8, 24]
const FBCONFIG_ATTRIBS = PROPERTIES.length + 4

export const extension = {
  name: 'GLX',
  handle(ctx) {
    const r = ctx.req.r
    switch (ctx.req.data) {
      case GLX.QueryVersion: return query_version(ctx, r)
      case GLX.GetFBConfigs: return get_fbconfigs(ctx, r)
      case GLX.GetVisualConfigs: return get_visual_configs(ctx, r)
      case GLX.CreateContext: return create_context(ctx, r)
      case GLX.CreateNewContext: return create_new_context(ctx, r)
      case GLX.DestroyContext: return destroy_context(ctx, r)
      case GLX.MakeCurrent: return make_current(ctx, r)
      case GLX.MakeContextCurrent: return make_context_current(ctx, r)
      case GLX.CreateWindow: return create_window(ctx, r)
      case GLX.CreatePbuffer: return create_pbuffer(ctx, r)
      case GLX.DestroyPbuffer: return destroy_pbuffer(ctx, r)
      case GLX.GetDrawableAttributes: return get_drawable_attributes(ctx, r)
      case GLX.ChangeDrawableAttributes: return change_drawable_attributes(ctx, r)
      case GLX.IsDirect: return is_direct(ctx, r)
      case GLX.QueryServerString: return query_server_string(ctx, r)
      case GLX.QueryExtensionsString: return query_extensions_string(ctx, r)
      case GLX.SwapBuffers: return swap_buffers(ctx, r)
      case GLX.SwapInterval: return swap_interval(ctx, r)
      default: return ctx.bad()
    }
  },
}

const glx = (state) => state.glx ?? (state.glx = { contexts: new Map(), drawables: new Map(), windows: new Map(), pbuffers: new Map(), current: 0, swapInterval: 0 })

const query_version = (ctx, r) => {
  r.u32()
  r.u32()
  return ctx.reply(0, (w) => { w.u32(SERVER_MAJOR); w.u32(SERVER_MINOR) })
}

const write_values = (w) => {
  for (const value of PROPERTY_VALUES) w.u32(value)
}

const get_fbconfigs = (ctx, r) => {
  r.u32()
  return ctx.reply(0, (w) => {
    w.u32(1).u32(FBCONFIG_ATTRIBS).pad(16)
    w.u32(1).u32(ctx.state.screen.rootVisual).u32(GLX_RENDER_TYPE_BIT.RGBA)
    w.u32(GLX_DRAWABLE_TYPE.Window | GLX_DRAWABLE_TYPE.Pbuffer)
    write_values(w)
  })
}

const get_visual_configs = (ctx, r) => {
  r.u32()
  return ctx.reply(0, (w) => {
    w.u32(1).u32(PROPERTIES.length + 1).pad(16)
    w.u32(ctx.state.screen.rootVisual)
    write_values(w)
  })
}

const create_context = (ctx, r) => {
  const context = r.u32()
  const visual = r.u32()
  const screen = r.u32()
  const share = r.u32()
  r.skip(4)
  glx(ctx.state).contexts.set(context, { id: context, visual, screen, share })
  return null
}

const create_new_context = (ctx, r) => {
  const context = r.u32()
  const fbconfig = r.u32()
  const screen = r.u32()
  const share = r.u32()
  r.skip(4)
  const count = r.u32()
  const attributes = []
  for (let i = 0; i < count; i++) attributes.push(r.u32())
  glx(ctx.state).contexts.set(context, { id: context, fbconfig, screen, share, attributes })
  return null
}

const destroy_context = (ctx, r) => {
  glx(ctx.state).contexts.delete(r.u32())
  return null
}

const make_current = (ctx, r) => {
  r.u32()
  const context = r.u32()
  r.u32()
  glx(ctx.state).current = context
  return ctx.reply(0, (w) => w.u32(context))
}

const make_context_current = (ctx, r) => {
  r.u32()
  const drawable = r.u32()
  r.u32()
  const context = r.u32()
  const state = glx(ctx.state)
  state.current = context
  state.drawable = drawable
  return ctx.reply(0, (w) => w.u32(context))
}

const create_window = (ctx, r) => {
  const config = r.u32()
  const window = r.u32()
  r.rest()
  glx(ctx.state).windows.set(window, { window, config })
  glx(ctx.state).drawables.set(window, window)
  return null
}

const create_pbuffer = (ctx, r) => {
  const config = r.u32()
  const pbuffer = r.u32()
  r.rest()
  glx(ctx.state).pbuffers.set(pbuffer, { pbuffer, config })
  glx(ctx.state).drawables.set(pbuffer, pbuffer)
  return null
}

const destroy_pbuffer = (ctx, r) => {
  const id = r.u32()
  glx(ctx.state).pbuffers.delete(id)
  glx(ctx.state).drawables.delete(id)
  return null
}

const get_drawable_attributes = (ctx, r) => {
  const drawable = r.u32()
  const id = glx(ctx.state).drawables.get(drawable) ?? drawable
  const record = ctx.state.resources.get(id)
  return ctx.reply(0, (w) => {
    w.u32(2).pad(20)
    w.u32(GLX_FBCONFIG.Width).u32(record?.width ?? ctx.state.screen.width)
    w.u32(GLX_FBCONFIG.Height).u32(record?.height ?? ctx.state.screen.height)
  })
}

const change_drawable_attributes = (ctx, r) => {
  r.u32()
  r.u32()
  r.rest()
  return null
}

const is_direct = (ctx, r) => {
  r.u32()
  return ctx.reply(0, (w) => w.u8(1))
}

const server_string = (name) => (name === GLX_STRING.Vendor ? 'dominux' : name === GLX_STRING.Version ? '1.4' : EXTENSIONS)

const string_reply = (ctx, text) =>
  ctx.reply(0, (w) => { w.pad(4).u32(text.length).pad(16); w.string8(text); w.align() })

const query_server_string = (ctx, r) => {
  r.u32()
  return string_reply(ctx, server_string(r.u32()))
}

const query_extensions_string = (ctx, r) => {
  r.u32()
  return string_reply(ctx, EXTENSIONS)
}

const swap_buffers = (ctx, r) => {
  const drawable = r.u32()
  r.u32()
  const state = ctx.state
  const id = glx(state).drawables.get(drawable) ?? drawable
  const window = state.resources.get(id)
  queue_present(state, { window: window?.id ?? drawable, pixmap: 0, serial: 0, client: ctx.client.id })
  return null
}

const swap_interval = (ctx, r) => {
  r.u32()
  glx(ctx.state).swapInterval = r.u32()
  return null
}

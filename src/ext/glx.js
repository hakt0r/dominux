// GLX 1.4 — contexts, drawables, FBConfigs and swap-to-present.

import {
  GLX,
  GLX_DRAWABLE_TYPE,
  GLX_RENDER_TYPE_BIT,
  GLX_FBCONFIG,
  GLX_STRING,
  GLX_SWAP_METHOD,
  GLX_TEXTURE_TARGET,
  GLX_VISUAL,
} from '../protocol/glx.js'
import { queue_present } from '../server/present.js'

const SERVER_MAJOR = 1
const SERVER_MINOR = 4
const EXTENSIONS = 'GLX_ARB_create_context GLX_EXT_texture_from_pixmap GLX_MESA_query_renderer'
const TRUE_COLOR = 4
const COLOR_BITS = 8
const ALPHA_BITS = 8
const BUFFER_SIZE = COLOR_BITS * 3 + ALPHA_BITS
const STENCIL_BITS = 8
const VISUAL_PROPERTIES = 40
const FBCONFIG_ATTRIBS = 44
const BIND_TO_TEXTURE_TARGETS = GLX_TEXTURE_TARGET.Bit2D | GLX_TEXTURE_TARGET.BitRectangle
const DRAWABLE_TYPES = GLX_DRAWABLE_TYPE.Window | GLX_DRAWABLE_TYPE.Pixmap | GLX_DRAWABLE_TYPE.Pbuffer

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
      case GLX.CreateContextAttribsARB: return create_context_attribs(ctx, r)
      case GLX.SetClientInfoARB: return set_client_info(ctx, r)
      case GLX.SetClientInfo2ARB: return set_client_info(ctx, r)
      case GLX.DestroyContext: return destroy_context(ctx, r)
      case GLX.MakeCurrent: return make_current(ctx, r)
      case GLX.MakeContextCurrent: return make_context_current(ctx, r)
      case GLX.CreateWindow: return create_window(ctx, r)
      case GLX.CreatePbuffer: return create_pbuffer(ctx, r)
      case GLX.DestroyPbuffer: return destroy_pbuffer(ctx, r)
      case GLX.GetDrawableAttributes: return get_drawable_attributes(ctx, r)
      case GLX.ChangeDrawableAttributes: return change_drawable_attributes(ctx, r)
      case GLX.QueryContext: return query_context(ctx, r)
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

const write_pairs = (w, values) => {
  for (const value of values) w.u32(value)
}

const VISUAL_PAIRS = [
  GLX_FBCONFIG.ConfigCaveat, GLX_VISUAL.None, GLX_FBCONFIG.TransparentType, GLX_VISUAL.None,
  GLX_FBCONFIG.TransparentRedValue, GLX_FBCONFIG.DontCare, GLX_FBCONFIG.TransparentGreenValue, GLX_FBCONFIG.DontCare,
  GLX_FBCONFIG.TransparentBlueValue, GLX_FBCONFIG.DontCare, GLX_FBCONFIG.TransparentAlphaValue, GLX_FBCONFIG.DontCare,
  GLX_FBCONFIG.TransparentIndexValue, 0, GLX_FBCONFIG.Samples, 0,
  GLX_FBCONFIG.SampleBuffers, 0, GLX_FBCONFIG.VisualSelectGroupSgix, 0,
  0, 0,
]

const write_visual_config = (w, screen) => {
  w.u32(screen.rootVisual)
  w.u32(TRUE_COLOR)
  w.u32(1)
  w.u32(COLOR_BITS).u32(COLOR_BITS).u32(COLOR_BITS).u32(ALPHA_BITS)
  w.u32(0).u32(0).u32(0).u32(0)
  w.u32(1).u32(0)
  w.u32(BUFFER_SIZE)
  w.u32(screen.rootDepth)
  w.u32(STENCIL_BITS)
  w.u32(0).u32(0)
  write_pairs(w, VISUAL_PAIRS)
}

const fbconfig_pairs = (screen) => [
  GLX_FBCONFIG.VisualID, screen.rootVisual, GLX_FBCONFIG.FBConfigID, screen.rootVisual,
  GLX_FBCONFIG.XRenderable, 1, GLX_FBCONFIG.Rgba, 1,
  GLX_FBCONFIG.RenderType, GLX_RENDER_TYPE_BIT.RGBA, GLX_FBCONFIG.DoubleBuffer, 1,
  GLX_FBCONFIG.Stereo, 0, GLX_FBCONFIG.BufferSize, BUFFER_SIZE,
  GLX_FBCONFIG.Level, 0, GLX_FBCONFIG.AuxBuffers, 0,
  GLX_FBCONFIG.RedSize, COLOR_BITS, GLX_FBCONFIG.GreenSize, COLOR_BITS,
  GLX_FBCONFIG.BlueSize, COLOR_BITS, GLX_FBCONFIG.AlphaSize, ALPHA_BITS,
  GLX_FBCONFIG.AccumRedSize, 0, GLX_FBCONFIG.AccumGreenSize, 0,
  GLX_FBCONFIG.AccumBlueSize, 0, GLX_FBCONFIG.AccumAlphaSize, 0,
  GLX_FBCONFIG.DepthSize, screen.rootDepth, GLX_FBCONFIG.StencilSize, STENCIL_BITS,
  GLX_FBCONFIG.XVisualType, GLX_VISUAL.TrueColor, GLX_FBCONFIG.ConfigCaveat, GLX_VISUAL.None,
  GLX_FBCONFIG.TransparentType, GLX_VISUAL.None, GLX_FBCONFIG.TransparentRedValue, GLX_FBCONFIG.DontCare,
  GLX_FBCONFIG.TransparentGreenValue, GLX_FBCONFIG.DontCare, GLX_FBCONFIG.TransparentBlueValue, GLX_FBCONFIG.DontCare,
  GLX_FBCONFIG.TransparentAlphaValue, GLX_FBCONFIG.DontCare, GLX_FBCONFIG.TransparentIndexValue, 0,
  GLX_FBCONFIG.SwapMethodOml, GLX_SWAP_METHOD.UndefinedOml, GLX_FBCONFIG.Samples, 0,
  GLX_FBCONFIG.SampleBuffers, 0, GLX_FBCONFIG.VisualSelectGroupSgix, 0,
  GLX_FBCONFIG.DrawableType, DRAWABLE_TYPES, GLX_FBCONFIG.BindToTextureRgb, 1,
  GLX_FBCONFIG.BindToTextureRgba, 1, GLX_FBCONFIG.BindToMipmapTexture, 0,
  GLX_FBCONFIG.BindToTextureTargets, BIND_TO_TEXTURE_TARGETS, GLX_FBCONFIG.YInverted, GLX_FBCONFIG.DontCare,
  GLX_FBCONFIG.MaxPbufferWidth, screen.width, GLX_FBCONFIG.MaxPbufferHeight, screen.height,
  GLX_FBCONFIG.MaxPbufferPixels, screen.width * screen.height, GLX_FBCONFIG.OptimalPbufferWidthSgix, 0,
  GLX_FBCONFIG.OptimalPbufferHeightSgix, 0, 0, 0,
]

const write_fbconfig = (w, screen) => write_pairs(w, fbconfig_pairs(screen))

const get_fbconfigs = (ctx, r) => {
  r.u32()
  const screen = ctx.state.screen
  return ctx.reply(0, (w) => {
    w.u32(1).u32(FBCONFIG_ATTRIBS).pad(16)
    write_fbconfig(w, screen)
  })
}

const get_visual_configs = (ctx, r) => {
  r.u32()
  const screen = ctx.state.screen
  return ctx.reply(0, (w) => {
    w.u32(1).u32(VISUAL_PROPERTIES).pad(16)
    write_visual_config(w, screen)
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
  r.u32()
  const share = r.u32()
  r.skip(4)
  glx(ctx.state).contexts.set(context, { id: context, fbconfig, screen, share })
  return null
}

const create_context_attribs = (ctx, r) => {
  const context = r.u32()
  const fbconfig = r.u32()
  const screen = r.u32()
  const share = r.u32()
  r.skip(4)
  r.rest()
  glx(ctx.state).contexts.set(context, { id: context, fbconfig, screen, share })
  return null
}

const set_client_info = (_ctx, r) => {
  r.rest()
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

const change_drawable_attributes = (_ctx, r) => {
  r.u32()
  r.u32()
  r.rest()
  return null
}

const query_context = (ctx, r) => {
  r.u32()
  return ctx.reply(0, (w) => { w.u32(0).pad(20) })
}

const is_direct = (ctx, r) => {
  r.u32()
  return ctx.reply(0, (w) => w.u8(1))
}

const server_string = (name) => (name === GLX_STRING.Vendor ? 'dominux' : name === GLX_STRING.Version ? '1.4' : EXTENSIONS)

const string_reply = (ctx, text) =>
  ctx.reply(0, (w) => { w.pad(4).u32(text.length + 1).pad(16); w.string8(text); w.u8(0); w.align() })

const query_server_string = (ctx, r) => {
  r.u32()
  return string_reply(ctx, server_string(r.u32()))
}

const query_extensions_string = (ctx, r) => {
  r.u32()
  return string_reply(ctx, EXTENSIONS)
}

const swap_buffers = (ctx, r) => {
  r.u32()
  const drawable = r.u32()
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

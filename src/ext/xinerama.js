// Xinerama 1.1 — a single head spanning the whole screen.

import { XINERAMA } from '../protocol/xinerama.js'

export const extension = {
  name: 'Xinerama',
  handle(ctx) {
    const r = ctx.req.r
    switch (ctx.req.data) {
      case XINERAMA.QueryVersion: return query_version(ctx, r)
      case XINERAMA.GetState: return ctx.reply(1)
      case XINERAMA.GetScreenCount: return get_screen_count(ctx)
      case XINERAMA.GetScreenSize: return get_screen_size(ctx)
      case XINERAMA.IsActive: return ctx.reply(1)
      case XINERAMA.QueryScreens: return query_screens(ctx)
      default: return ctx.bad()
    }
  },
}

const query_version = (ctx, r) => {
  const client_major = r.u8()
  const client_minor = r.u8()
  const [major, minor] = ctx.extension.version
  const version = client_major === major ? [major, Math.min(client_minor, minor)] : (client_major < major ? [client_major, client_minor] : [major, minor])
  return ctx.reply(version[0], (w) => { w.u32(version[0]); w.u32(version[1]) })
}

const get_screen_count = (ctx) => ctx.reply(1, (w) => w.u32(1))

const get_screen_size = (ctx) =>
  ctx.reply(0, (w) => w.u32(ctx.state.screen.width).u32(ctx.state.screen.height))

const query_screens = (ctx) => {
  const screen = ctx.state.screen
  return ctx.reply(0, (w) => {
    w.u32(1)
    w.u32(screen.root).i16(0).i16(0).i16(screen.width).i16(screen.height)
    w.pad(28)
  })
}

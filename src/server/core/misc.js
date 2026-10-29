// core/misc — extension lookup, best-size, screen saver and client control.

import { CORE, ERROR } from '../../protocol/opcodes.js'
import { get_resource } from '../resources.js'
import { read_string } from './helpers.js'

const query_extension = (ctx) => {
  const r = ctx.req.r
  const length = r.u16()
  r.pad(2)
  const name = read_string(r, length)
  const entry = ctx.state.byName?.get(name) ?? null
  return ctx.reply(0, (w) => {
    w.u8(entry === null ? 0 : 1)
    w.u8(entry?.major ?? 0)
    w.u8(entry?.firstEvent ?? 0)
    w.u8(entry?.firstError ?? 0)
  })
}

const list_extensions = (ctx) => {
  const entries = [...(ctx.state.byMajor?.values() ?? [])].sort((a, b) => a.major - b.major)
  return ctx.reply(entries.length, (w) => {
    w.pad(24)
    for (const entry of entries) w.u8(entry.name.length).string8(entry.name)
  })
}

const query_best_size = (ctx) => {
  const r = ctx.req.r
  const drawableId = r.u32()
  const width = r.u16()
  const height = r.u16()
  if (ctx.res(drawableId, 'drawable') === null) return ctx.error(ERROR.Drawable, drawableId)
  return ctx.reply(0, (w) => w.u16(width).u16(height))
}

const screen_saver = (state) =>
  (state.screenSaver ??= { timeout: 0, interval: 0, preferBlanking: 2, allowExposures: 1 })

const set_screen_saver = (ctx) => {
  const r = ctx.req.r
  const saver = screen_saver(ctx.state)
  saver.timeout = r.i16()
  saver.interval = r.i16()
  saver.preferBlanking = r.u8()
  saver.allowExposures = r.u8()
  return null
}

const get_screen_saver = (ctx) => {
  const saver = screen_saver(ctx.state)
  return ctx.reply(0, (w) =>
    w.u16(saver.timeout).u16(saver.interval).u8(saver.preferBlanking).u8(saver.allowExposures))
}

const force_screen_saver = (ctx) => {
  ctx.state.screenSaverForced = ctx.req.data !== 0
  return null
}

const kill_client = (ctx) => {
  const { state } = ctx
  const resource = ctx.req.r.u32()
  const record = get_resource(state, resource)
  const target = state.clients.find((client) => client.id === resource || client.base === resource) ??
    state.clients.find((client) => client.id === record?.owner) ?? null
  if (target !== null) target.closed = true
  return null
}

const set_close_down_mode = (ctx) => {
  ctx.state.closeDownMode = ctx.req.data
  return null
}

const no_operation = () => null

const grab_pointer = (ctx) => ctx.reply(0)

export const MISC_HANDLERS = {
  [CORE.QueryExtension]: query_extension,
  [CORE.ListExtensions]: list_extensions,
  [CORE.QueryBestSize]: query_best_size,
  [CORE.SetScreenSaver]: set_screen_saver,
  [CORE.GetScreenSaver]: get_screen_saver,
  [CORE.ForceScreenSaver]: force_screen_saver,
  [CORE.KillClient]: kill_client,
  [CORE.SetCloseDownMode]: set_close_down_mode,
  [CORE.NoOperation]: no_operation,
  [CORE.ChangeSaveSet]: no_operation,
  [CORE.SendEvent]: no_operation,
  [CORE.GrabServer]: no_operation,
  [CORE.UngrabServer]: no_operation,
  [CORE.GrabButton]: no_operation,
  [CORE.UngrabButton]: no_operation,
  [CORE.ChangeActivePointerGrab]: no_operation,
  [CORE.GrabKeyboard]: no_operation,
  [CORE.UngrabKeyboard]: no_operation,
  [CORE.GrabKey]: no_operation,
  [CORE.UngrabKey]: no_operation,
  [CORE.AllowEvents]: no_operation,
  [CORE.GrabPointer]: grab_pointer,
  [CORE.UngrabPointer]: no_operation,
}

// core/misc — extension lookup, best-size, screen saver and client control.

import { CORE, ERROR } from '../../protocol/opcodes.js'
import { get_resource } from '../resources.js'
import { client_mask, deliver_to_client } from '../events.js'
import { grab_button, grab_key, ungrab_button, ungrab_key } from '../grabs.js'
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

const grab_keyboard = (ctx) => ctx.reply(0)

const grab_key_request = (ctx) => {
  const r = ctx.req.r
  const code = ctx.req.data
  const window = r.u32()
  const modifiers = r.u16()
  const ownerEvents = r.u8()
  const pointerMode = r.u8()
  const keyboardMode = r.u8()
  if (ctx.res(window, 'window') === null) return ctx.error(ERROR.Window, window)
  grab_key(ctx.state, { client: ctx.client, window, code, modifiers, ownerEvents, pointerMode, keyboardMode })
  return null
}

const ungrab_key_request = (ctx) => {
  const r = ctx.req.r
  const code = ctx.req.data
  const window = r.u32()
  const modifiers = r.u16()
  ungrab_key(ctx.state, { client: ctx.client, window, code, modifiers })
  return null
}

const grab_button_request = (ctx) => {
  const r = ctx.req.r
  const ownerEvents = ctx.req.data
  const window = r.u32()
  const eventMask = r.u16()
  const pointerMode = r.u8()
  const keyboardMode = r.u8()
  const confineTo = r.u32()
  const cursor = r.u32()
  const code = r.u8()
  r.u8()
  const modifiers = r.u16()
  if (ctx.res(window, 'window') === null) return ctx.error(ERROR.Window, window)
  grab_button(ctx.state, { client: ctx.client, window, code, modifiers, eventMask, pointerMode, keyboardMode, confineTo, cursor, ownerEvents })
  return null
}

const ungrab_button_request = (ctx) => {
  const r = ctx.req.r
  const code = ctx.req.data
  const window = r.u32()
  const modifiers = r.u16()
  ungrab_button(ctx.state, { client: ctx.client, window, code, modifiers })
  return null
}

const selectors_of = (state, window, mask) =>
  state.clients.filter((client) => !client.closed && (client_mask(window, client) & mask) !== 0)

const owners_of = (state, window) =>
  state.clients.filter((client) => !client.closed && client.id === window.owner)

const addressed = (event, destination, client) => {
  const bytes = new Uint8Array(32)
  bytes.set(event)
  const view = new DataView(bytes.buffer)
  view.setUint16(2, client.sequence & 0xffff, client.little)
  view.setUint32(4, destination, client.little)
  return bytes
}

const send_event = (ctx) => {
  const { state } = ctx
  const r = ctx.req.r
  const destination = r.u32()
  const mask = r.u32()
  const window = ctx.res(destination, 'window')
  if (window === null) return ctx.error(ERROR.Window, destination)
  const event = r.rest().subarray(0, 32)
  const targets = mask === 0 ? owners_of(state, window) : selectors_of(state, window, mask)
  for (const client of targets) deliver_to_client(client, addressed(event, destination, client))
  return null
}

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
  [CORE.SendEvent]: send_event,
  [CORE.GrabServer]: no_operation,
  [CORE.UngrabServer]: no_operation,
  [CORE.GrabButton]: grab_button_request,
  [CORE.UngrabButton]: ungrab_button_request,
  [CORE.ChangeActivePointerGrab]: no_operation,
  [CORE.GrabKeyboard]: grab_keyboard,
  [CORE.UngrabKeyboard]: no_operation,
  [CORE.GrabKey]: grab_key_request,
  [CORE.UngrabKey]: ungrab_key_request,
  [CORE.AllowEvents]: no_operation,
  [CORE.GrabPointer]: grab_pointer,
  [CORE.UngrabPointer]: no_operation,
}

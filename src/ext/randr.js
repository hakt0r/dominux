// RANDR 1.6 — screen resources, outputs, crtcs and monitors.

import { RANDR, RANDR_CONNECTION, RANDR_ROTATION, RANDR_SET_CONFIG } from '../protocol/randr.js'

const REFRESH_CLOCK = 148500

export const extension = {
  name: 'RANDR',
  handle(ctx) {
    const r = ctx.req.r
    switch (ctx.req.data) {
      case RANDR.QueryVersion: return query_version(ctx, r)
      case RANDR.OldGetScreenInfo: return screen_info(ctx, r)
      case RANDR.SetScreenConfig: return set_screen_config(ctx, r)
      case RANDR.OldScreenChangeSelectInput: return select_input(ctx, r)
      case RANDR.SelectInput: return select_input(ctx, r)
      case RANDR.GetScreenInfo: return screen_info(ctx, r)
      case RANDR.GetScreenSizeRange: return screen_size_range(ctx, r)
      case RANDR.SetScreenSize: return set_screen_size(ctx, r)
      case RANDR.GetScreenResources: return screen_resources(ctx, r)
      case RANDR.GetOutputInfo: return output_info(ctx, r)
      case RANDR.ListOutputProperties: return list_output_properties(ctx, r)
      case RANDR.QueryOutputProperty: return query_output_property(ctx, r)
      case RANDR.ConfigureOutputProperty: return null
      case RANDR.ChangeOutputProperty: return null
      case RANDR.DeleteOutputProperty: return null
      case RANDR.GetOutputProperty: return get_output_property(ctx, r)
      case RANDR.GetCrtcInfo: return crtc_info(ctx, r)
      case RANDR.SetCrtcConfig: return set_crtc_config(ctx, r)
      case RANDR.GetCrtcGammaSize: return ctx.reply(0, (w) => w.u16(256).pad(2))
      case RANDR.GetCrtcGamma: return crtc_gamma(ctx, r)
      case RANDR.SetCrtcGamma: return set_crtc_gamma(ctx, r)
      case RANDR.GetCrtcTransform: return get_crtc_transform(ctx, r)
      case RANDR.GetPanning: return get_panning(ctx, r)
      case RANDR.GetScreenResourcesCurrent: return screen_resources(ctx, r)
      case RANDR.SetOutputPrimary: return set_output_primary(ctx, r)
      case RANDR.GetOutputPrimary: return get_output_primary(ctx, r)
      case RANDR.GetProviders: return providers(ctx, r)
      case RANDR.GetMonitors: return monitors(ctx, r)
      default: return ctx.bad()
    }
  },
}

const outputs_of = (state) => state.backend?.outputs ?? [{
  name: 'default',
  id: 1,
  crtc: 0,
  width: state.screen.width,
  height: state.screen.height,
  x: 0,
  y: 0,
  mmWidth: state.screen.mmWidth,
  mmHeight: state.screen.mmHeight,
  connected: true,
  primary: true,
  mode: `${state.screen.width}x${state.screen.height}`,
}]

const crtcs_of = (state) => [...new Set(outputs_of(state).map((output) => output.crtc))]

const modes_of = (state) => {
  const modes = []
  const seen = new Set()
  for (const output of outputs_of(state)) {
    const name = output.mode ?? `${output.width}x${output.height}`
    if (seen.has(name)) continue
    seen.add(name)
    const [width, height] = name.split('x').map(Number)
    modes.push({ id: 0x100 + modes.length, name, width, height })
  }
  return modes
}

const mode_of = (state, output) => {
  const name = output.mode ?? `${output.width}x${output.height}`
  return modes_of(state).find((mode) => mode.name === name) ?? null
}

const query_version = (ctx, r) => {
  const client_major = r.u32()
  const client_minor = r.u32()
  const [major, minor] = ctx.extension.version
  const version = client_major === major ? [major, Math.min(client_minor, minor)] : (client_major < major ? [client_major, 0] : [major, minor])
  return ctx.reply(0, (w) => { w.u32(version[0]); w.u32(version[1]) })
}

const write_mode = (w, mode) => {
  w.u32(mode.id).u16(mode.width).u16(mode.height).u32(REFRESH_CLOCK)
  w.u16(mode.width).u16(mode.width + 88).u16(mode.width + 104).u16(0)
  w.u16(mode.height).u16(mode.height + 4).u16(mode.height + 39).u16(mode.name.length)
  w.u32(0)
}

const names_bytes = (modes) => modes.reduce((sum, mode) => sum + mode.name.length + ((4 - mode.name.length % 4) % 4), 0)

const screen_resources = (ctx, r) => {
  r.u32()
  const state = ctx.state
  const outputs = outputs_of(state)
  const crtcs = crtcs_of(state)
  const modes = modes_of(state)
  return ctx.reply(0, (w) => {
    w.u32(state.time).u32(state.time)
    w.u16(crtcs.length).u16(outputs.length).u16(modes.length).u16(names_bytes(modes)).pad(8)
    for (const crtc of crtcs) w.u32(crtc)
    for (const output of outputs) w.u32(output.id)
    for (const mode of modes) write_mode(w, mode)
    for (const mode of modes) { w.string8(mode.name); w.align() }
  })
}

const output_info = (ctx, r) => {
  const id = r.u32()
  r.u32()
  const output = outputs_of(ctx.state).find((candidate) => candidate.id === id)
  const mode = output === undefined ? null : mode_of(ctx.state, output)
  const status = output === undefined ? RANDR_CONNECTION.Disconnected : RANDR_CONNECTION.Connected
  const name = output?.name ?? ''
  const crtcs = output === undefined ? [] : [output.crtc]
  const modes = mode === null ? [] : [mode.id]
  return ctx.reply(0, (w) => {
    w.u32(ctx.state.time).u32(output?.crtc ?? 0).u32(output?.mmWidth ?? 0).u32(output?.mmHeight ?? 0)
    w.u8(status).u8(0)
    w.u16(crtcs.length).u16(modes.length).u16(0).u16(0).u16(name.length)
    for (const crtc of crtcs) w.u32(crtc)
    for (const id of modes) w.u32(id)
    w.string8(name)
  })
}

const output_of = (state, id) => outputs_of(state).find((output) => output.id === id) ?? null

const list_output_properties = (ctx, r) => {
  const output = output_of(ctx.state, r.u32())
  const properties = output?.properties ?? []
  return ctx.reply(0, (w) => {
    w.u16(properties.length).pad(22)
    for (const atom of properties) w.u32(atom)
  })
}

const query_output_property = (ctx, r) => {
  const output = output_of(ctx.state, r.u32())
  r.u32()
  return ctx.reply(output === null ? 0 : 1, (w) => {
    w.u8(0).pad(3)
    w.u32(0).pad(16)
  })
}

const get_output_property = (ctx, r) => {
  const output = output_of(ctx.state, r.u32())
  const property = r.u32()
  r.u32()
  r.u32()
  r.u32()
  const remove = r.u8()
  r.pad(3)
  const values = output?.propertyValues?.get?.(property) ?? null
  if (remove === 1) output?.propertyValues?.delete?.(property)
  const data = values?.data ?? new Uint8Array(0)
  return ctx.reply(0, (w) => {
    w.u32(values?.type ?? 0).u32(0).u32(data.length / Math.max(1, (values?.format ?? 8) / 8))
    w.u8(values?.format ?? 0).pad(11)
    w.bytes(data)
  })
}

const crtc_info = (ctx, r) => {
  const id = r.u32()
  r.u32()
  const output = outputs_of(ctx.state).find((candidate) => candidate.crtc === id)
  const mode = output === undefined ? null : mode_of(ctx.state, output)
  const status = output === undefined ? RANDR_SET_CONFIG.Failed : RANDR_SET_CONFIG.Success
  return ctx.reply(status, (w) => {
    w.u32(ctx.state.time)
    w.i16(output?.x ?? 0).i16(output?.y ?? 0).u16(output?.width ?? 0).u16(output?.height ?? 0)
    w.u32(mode?.id ?? 0)
    w.u16(RANDR_ROTATION.Rotate0).u16(RANDR_ROTATION.Rotate0)
    w.u16(output === undefined ? 0 : 1).u16(output === undefined ? 0 : 1)
    if (output !== undefined) { w.u32(output.id); w.u32(output.id) }
  })
}

const set_crtc_config = (ctx, r) => {
  const id = r.u32()
  r.u32()
  r.u32()
  const x = r.i16()
  const y = r.i16()
  const mode = r.u32()
  r.u16()
  r.skip(2)
  const count = r.u16()
  const outputs = []
  for (let i = 0; i < count; i++) outputs.push(r.u32())
  const record = ctx.state.backend?.outputs?.find((candidate) => candidate.crtc === id)
  if (record !== undefined) Object.assign(record, { x, y, mode })
  ctx.state.randrCrtcs ??= new Map()
  ctx.state.randrCrtcs.set(id, { x, y, mode, outputs, rotation: 0 })
  return ctx.reply(RANDR_SET_CONFIG.Success, (w) => w.u32(ctx.state.time))
}

const crtc_gamma = (ctx, r) => {
  r.u32()
  return ctx.reply(0, (w) => {
    w.u16(256).pad(22)
    for (let i = 0; i < 768; i++) w.u16(0)
  })
}

const get_crtc_transform = (ctx, r) => {
  r.u32()
  return ctx.reply(0, (w) => w.pad(88))
}

const get_panning = (ctx, r) => {
  const id = r.u32()
  const output = outputs_of(ctx.state).find((candidate) => candidate.crtc === id)
  return ctx.reply(RANDR_SET_CONFIG.Success, (w) => {
    w.u32(ctx.state.time)
    w.u16(0).u16(0).u16(output?.width ?? 0).u16(output?.height ?? 0)
    w.u16(0).u16(0).u16(0).u16(0)
    w.i16(0).i16(0).i16(0).i16(0)
  })
}

const set_crtc_gamma = (_ctx, r) => {
  r.u32()
  r.u16()
  r.skip(2)
  r.rest()
  return null
}

const set_output_primary = (ctx, r) => {
  r.u32()
  ctx.state.randrPrimary = r.u32()
  return null
}

const get_output_primary = (ctx, r) => {
  r.u32()
  const output = outputs_of(ctx.state).find((candidate) => candidate.primary)
  return ctx.reply(0, (w) => w.u32(ctx.state.randrPrimary ?? output?.id ?? 0))
}

const providers = (ctx) =>
  ctx.reply(0, (w) => w.u32(0).pad(20))

const monitors = (ctx, r) => {
  r.u32()
  r.u8()
  r.skip(3)
  const outputs = outputs_of(ctx.state)
  const width = outputs.reduce((sum, output) => sum + output.width, 0)
  const height = outputs.reduce((max, output) => Math.max(max, output.height), 0)
  return ctx.reply(0, (w) => {
    w.u32(ctx.state.time).u32(1).u32(outputs.length).pad(12)
    w.u32(ctx.atom('default'))
    w.u8(1).u8(1).u16(outputs.length)
    w.i16(0).i16(0).u16(width).u16(height)
    w.u32(ctx.state.screen.mmWidth).u32(ctx.state.screen.mmHeight)
    for (const output of outputs) w.u32(output.id)
  })
}

const screen_size_range = (ctx) =>
  ctx.reply(0, (w) => w.u16(1).u16(1).u16(ctx.state.screen.width).u16(ctx.state.screen.height))

const set_screen_size = (ctx, r) => {
  r.u32()
  ctx.state.screen.width = r.u16()
  ctx.state.screen.height = r.u16()
  r.u32()
  r.u32()
  return null
}

const select_input = (ctx, r) => {
  const window = r.u32()
  const mask = r.u16()
  r.skip(2)
  ctx.state.randrSelection = { client: ctx.client.id, window, mask }
  return null
}

const set_screen_config = (ctx, r) => {
  r.u32()
  r.u32()
  r.u32()
  r.u16()
  r.u16()
  r.u16()
  r.skip(2)
  return ctx.reply(RANDR_SET_CONFIG.Success, (w) => w.u32(ctx.state.time))
}

const screen_info = (ctx, r) => {
  r.u32()
  const output = outputs_of(ctx.state)[0]
  return ctx.reply(RANDR_ROTATION.Rotate0, (w) => {
    w.u32(ctx.state.screen.root).u32(ctx.state.time).u32(ctx.state.time)
    w.u16(1).u16(0).u16(RANDR_ROTATION.Rotate0).u16(0).u16(0).pad(2)
    w.u16(output?.width ?? 0).u16(output?.height ?? 0)
    w.u16(output?.mmWidth ?? 0).u16(output?.mmHeight ?? 0)
  })
}

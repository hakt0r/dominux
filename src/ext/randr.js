// RANDR 1.6 — screen resources, outputs, crtcs and monitors.

import { RANDR, RANDR_CONNECTION, RANDR_ERROR, RANDR_ROTATION, RANDR_SET_CONFIG } from 'rt:x11/server/protocol/randr.js'

const PROVIDER_ID = 1
const PROVIDER_NAME = 'modesetting'
const MODE_ID_BASE = 0x100
const FALLBACK_REFRESH = 60
const FALLBACK_HBLANK = 160
const FALLBACK_VBLANK = 40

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
      case RANDR.GetProviders: return providers(ctx)
      case RANDR.GetProviderInfo: return provider_info(ctx, r)
      case RANDR.GetMonitors: return monitors(ctx, r)
      default: return ctx.bad()
    }
  },
}

const behind_outputs = (state) => state.backend?.outputs ?? [{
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

const logical_output = (state, output) => {
  const view = state.view
  if (view?.active !== true) return output
  const origin = view.toLogical(output.x ?? 0, output.y ?? 0)
  const size = view.toLogical(output.width ?? 0, output.height ?? 0)
  return { ...output, x: origin.x, y: origin.y, width: size.x, height: size.y }
}

const outputs_of = (state) => behind_outputs(state).map((output) => logical_output(state, output))

const crtcs_of = (state) => {
  const outputs = outputs_of(state)
  const active = outputs.filter((output) => output.crtc > 0).map((output) => output.crtc)
  return active.length > 0 ? [...new Set(active)] : [...new Set(outputs.map((output) => output.crtc))]
}

const descriptor_of = (output) => (typeof output?.mode === 'object' ? output.mode : null)

const mode_name = (output) => {
  const raw = output?.mode
  if (typeof raw === 'string') return raw
  if (typeof raw?.name === 'string' && raw.name.length > 0) return raw.name
  return `${output.width}x${output.height}`
}

const timing_of = (raw, width, height, refresh) => {
  const htotal = raw?.htotal > 0 ? raw.htotal : width + FALLBACK_HBLANK
  const vtotal = raw?.vtotal > 0 ? raw.vtotal : height + FALLBACK_VBLANK
  return {
    clock: raw?.clock > 0 ? raw.clock * 1000 : htotal * vtotal * refresh,
    hdisplay: raw?.hdisplay > 0 ? raw.hdisplay : width,
    hsyncStart: raw?.hsyncStart > 0 ? raw.hsyncStart : width + 8,
    hsyncEnd: raw?.hsyncEnd > 0 ? raw.hsyncEnd : width + 16,
    htotal,
    hskew: raw?.hskew ?? 0,
    vdisplay: raw?.vdisplay > 0 ? raw.vdisplay : height,
    vsyncStart: raw?.vsyncStart > 0 ? raw.vsyncStart : height + 1,
    vsyncEnd: raw?.vsyncEnd > 0 ? raw.vsyncEnd : height + 4,
    vtotal,
  }
}

const logical_timing = (state, timing) => {
  const view = state.view
  if (view?.active !== true) return timing
  const horizontal = view.toLogical(timing.hdisplay, timing.hsyncStart)
  const horizontal_end = view.toLogical(timing.hsyncEnd, timing.htotal)
  const vertical = view.toLogical(timing.vdisplay, timing.vsyncStart)
  const vertical_end = view.toLogical(timing.vsyncEnd, timing.vtotal)
  return {
    ...timing,
    hdisplay: horizontal.x, hsyncStart: horizontal.y, hsyncEnd: horizontal_end.x, htotal: horizontal_end.y,
    vdisplay: vertical.x, vsyncStart: vertical.y, vsyncEnd: vertical_end.x, vtotal: vertical_end.y,
  }
}

const mode_size = (state, output, raw) => {
  if (state.view?.active === true) return { width: output.width, height: output.height }
  return {
    width: raw?.hdisplay > 0 ? raw.hdisplay : output.width,
    height: raw?.vdisplay > 0 ? raw.vdisplay : output.height,
  }
}

const modes_of = (state) => {
  const modes = []
  const seen = new Set()
  for (const output of outputs_of(state)) {
    if (output.connected === false || !(output.width > 0) || !(output.height > 0)) continue
    const name = mode_name(output)
    if (seen.has(name)) continue
    seen.add(name)
    const raw = descriptor_of(output)
    const { width, height } = mode_size(state, output, raw)
    const refresh = raw?.vrefresh > 0 ? raw.vrefresh : FALLBACK_REFRESH
    const timing = logical_timing(state, timing_of(raw, width, height, refresh))
    modes.push({ id: MODE_ID_BASE + modes.length, name, width, height, ...timing })
  }
  return modes
}

const mode_of = (state, output) => {
  const name = mode_name(output)
  return modes_of(state).find((mode) => mode.name === name) ?? null
}

const query_version = (ctx, r) => {
  const client_major = r.u32()
  const client_minor = r.u32()
  const [major, minor] = ctx.extension.version
  const version = client_major === major ? [major, Math.min(client_minor, minor)] : (client_major < major ? [client_major, 0] : [major, minor])
  return ctx.reply(0, (w) => { w.u32(version[0]); w.u32(version[1]) })
}

// XRRModeInfo.dotClock is in Hz: X clients divide it by 1e6 for the MHz in
// `xrandr --verbose`, which is why the kernel's kHz value needs a x1000.
const write_mode = (w, mode) => {
  w.u32(mode.id).u16(mode.width).u16(mode.height).u32(Math.round(mode.clock))
  w.u16(mode.hsyncStart).u16(mode.hsyncEnd).u16(mode.htotal).u16(mode.hskew)
  w.u16(mode.vsyncStart).u16(mode.vsyncEnd).u16(mode.vtotal).u16(mode.name.length)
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
  const mode = output === undefined || output.connected === false ? null : mode_of(ctx.state, output)
  const connected = output !== undefined && output.connected !== false
  const status = connected ? RANDR_CONNECTION.Connected : RANDR_CONNECTION.Disconnected
  const name = output?.name ?? ''
  const crtcs = connected && output.crtc > 0 ? [output.crtc] : []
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
  if (record !== undefined) Object.assign(record, { x, y, selectedMode: mode })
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

// We drive KMS directly, so the provider is the modesetting one. mpv and
// modern toolkits enable XPresent only when a provider name matches a known
// Mesa driver, which is what makes Direct Present reach PresentPixmap.
const providers = (ctx) =>
  ctx.reply(0, (w) => {
    w.u32(ctx.state.time).u16(1).u16(0).pad(16).u32(PROVIDER_ID)
  })

const provider_info = (ctx, r) => {
  const id = r.u32()
  r.u32()
  if (id !== PROVIDER_ID) return ctx.error(RANDR_ERROR.BadRRProvider, id)
  const crtcs = crtcs_of(ctx.state)
  const outputs = outputs_of(ctx.state).map((output) => output.id)
  return ctx.reply(0, (w) => {
    w.u32(ctx.state.time).u32(0)
    w.u16(crtcs.length).u16(outputs.length).u16(0).u16(PROVIDER_NAME.length)
    w.pad(8)
    for (const crtc of crtcs) w.u32(crtc)
    for (const output of outputs) w.u32(output)
    w.string8(PROVIDER_NAME)
    w.align()
  })
}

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

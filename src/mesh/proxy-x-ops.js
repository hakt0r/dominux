import { attempt } from '../async.js'
import { configure_window, create_window, destroy_window, map_window } from 'rt:x11/wire.js'
import { create_frame_presenter } from './present.js'
import { atoms_of } from './atoms.js'
import {
  allocate_id,
  apply_properties,
  destroy_local,
  geometry_of,
  placement_of,
  property_signature,
  PROXY_ATOM_NAMES,
  PROXY_EVENT_MASK,
  send_packet,
} from './proxy-x-properties.js'
const metadata_error = (action, meta) => {
  if (meta === null || meta === undefined || typeof meta !== 'object' || typeof meta.window !== 'string') {
    return new Error(`proxy ${action} needs window metadata`)
  }
  return null
}
const proxy_record = (state, request, meta, xid, gc, placement, geometry) => ({
  window: meta.window,
  xid,
  gc,
  peer: request.peer ?? null,
  meta,
  parent: state.proxies.get(typeof meta.parent === 'string' ? meta.parent : '') ?? null,
  presenter: null,
  signature: property_signature(meta),
  width: geometry.width,
  height: geometry.height,
  placement_x: placement.x,
  placement_y: placement.y,
})
const discard_open = async (state, record, error) => {
  await destroy_local(state, record)
  state.proxies.delete(record.window)
  return error
}
const present_record = async (state, record, gc) => {
  const presenter = await create_frame_presenter({
    connection: state.connection,
    window: record.xid,
    depth: state.depth,
    transport: state.transport,
    gc,
  })
  if (presenter instanceof Error) return discard_open(state, record, presenter)
  record.presenter = presenter
  return null
}
export const open_proxy = async (state, request = {}) => {
  if (state.closed) return new Error('mesh x proxy is closed')
  const meta = request.meta
  const invalid = metadata_error('open', meta)
  if (invalid !== null) return invalid
  if (state.proxies.has(meta.window)) return new Error(`proxy window already open: ${meta.window}`)
  const geometry = geometry_of(meta)
  if (geometry instanceof Error) return geometry
  const atoms = await attempt(() => atoms_of(state, PROXY_ATOM_NAMES))
  if (atoms instanceof Error) return atoms
  const xid = allocate_id(state)
  const gc = allocate_id(state)
  const placement = placement_of(state, meta, geometry)
  const created = await send_packet(
    state.connection,
    create_window({
      window: xid,
      parent: placement.parent,
      x: placement.x,
      y: placement.y,
      width: geometry.width,
      height: geometry.height,
      border: 0,
      background: 0,
      override_redirect: meta.override_redirect === true,
      event_mask: PROXY_EVENT_MASK,
    }),
  )
  if (created !== null) return created
  const record = proxy_record(state, request, meta, xid, gc, placement, geometry)
  state.proxies.set(meta.window, record)
  const props = await apply_properties(state, record, atoms)
  if (props !== null) return discard_open(state, record, props)
  const presenter_error = await present_record(state, record, gc)
  if (presenter_error !== null) return presenter_error
  const mapped = await send_packet(state.connection, map_window(xid))
  if (mapped !== null) return discard_open(state, record, mapped)
  return {
    ok: true,
    window: meta.window,
    xid,
    width: geometry.width,
    height: geometry.height,
    override_redirect: meta.override_redirect === true,
    parent: placement.parent,
  }
}
const configure_values = (state, record, meta, geometry) => {
  const values = {}
  if (geometry.width !== record.width) values.width = geometry.width
  if (geometry.height !== record.height) values.height = geometry.height
  if (meta.override_redirect !== true) return values
  const placement = placement_of(state, meta, geometry)
  const parent_xid = record.parent?.xid ?? state.connection.root ?? state.connection.screen?.root ?? 0
  if (placement.parent === parent_xid && (placement.x !== record.placement_x || placement.y !== record.placement_y)) {
    values.x = placement.x
    values.y = placement.y
  }
  return values
}
const apply_record_update = async (state, record, signature) => {
  if (signature === record.signature) return null
  const atoms = await attempt(() => atoms_of(state, PROXY_ATOM_NAMES))
  if (atoms instanceof Error) return atoms
  const props = await apply_properties(state, record, atoms)
  if (props !== null) return props
  record.signature = signature
  return null
}
export const update_proxy = async (state, request = {}) => {
  const meta = request.meta
  const invalid = metadata_error('update', meta)
  if (invalid !== null) return invalid
  const record = state.proxies.get(meta.window)
  if (record === undefined) return new Error(`proxy window not open: ${meta.window}`)
  const geometry = geometry_of(meta)
  if (geometry instanceof Error) return geometry
  record.meta = meta
  const signature = property_signature(meta)
  const props_error = await apply_record_update(state, record, signature)
  if (props_error !== null) return props_error
  const values = configure_values(state, record, meta, geometry)
  if (Object.keys(values).length > 0) {
    const configured = await send_packet(state.connection, configure_window(record.xid, values))
    if (configured !== null) return configured
    record.width = geometry.width
    record.height = geometry.height
    if (values.x !== undefined) {
      record.placement_x = values.x
      record.placement_y = values.y
    }
  }
  return { ok: true, window: meta.window, xid: record.xid }
}
export const present_proxy = async (state, request = {}) => {
  const meta = request.metadata ?? request
  const record = state.proxies.get(meta?.window)
  if (record === undefined) return new Error(`proxy window not open: ${meta?.window}`)
  if (record.presenter === null) return new Error(`proxy window has no presenter: ${meta?.window}`)
  const payload = request.payload instanceof Uint8Array ? request.payload : new Uint8Array(0)
  const shown = await record.presenter.paint({ metadata: meta, payload })
  if (shown instanceof Error) return shown
  if (shown?.ok === false) return shown
  return {
    ok: true,
    ack: shown?.ack !== false,
    window: meta.window,
    serial: meta.serial,
    transport: shown?.transport,
  }
}
export const close_proxy = async (state, request = {}) => {
  const window = typeof request === 'string' ? request : request.window
  if (typeof window !== 'string' || window === '') return new Error('proxy close needs a window id')
  const record = state.proxies.get(window)
  if (record === undefined) return { ok: true, window, closed: false }
  for (const [key, entry] of [...state.proxies]) {
    if (key !== window && entry.parent === record) await close_proxy(state, { window: key })
  }
  state.proxies.delete(window)
  const presenter = record.presenter
  record.presenter = null
  let failure = null
  if (presenter !== null && typeof presenter.close === 'function') {
    const closed = await attempt(() => presenter.close())
    if (closed instanceof Error) failure = closed
  }
  const destroyed = await send_packet(state.connection, destroy_window(record.xid))
  if (destroyed !== null) failure = destroyed
  return failure === null ? { ok: true, window, closed: true } : { ok: false, errors: [failure.message] }
}
export const destroy_proxy = async (state) => {
  state.closed = true
  for (const window of [...state.proxies.keys()]) await close_proxy(state, { window })
  return { ok: true }
}
export const remote_window_of = (state, xid) => {
  for (const record of state.proxies.values()) if (record.xid === xid) return record.window
  return null
}

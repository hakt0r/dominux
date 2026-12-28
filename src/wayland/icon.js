import { change_property, delete_property } from 'rt:x11/server/properties.js'; import { notify_property } from 'rt:x11/server/events.js'; import { load_shim } from '../backend/shim.js'; const the_null = () => null; const the_error = (error) => error; const encoder = new TextEncoder(); const property_of = (state, window, name, type, format, data) => {
  const atom = state.atoms.intern(name); change_property(state, window, atom, state.atoms.intern(type), format, data, 0); notify_property(state, window, atom, state.time, false); return data }
const delete_prop = (state, window, name) => {
  const atom = state.atoms.intern(name); delete_property(window, atom); notify_property(state, window, atom, state.time, true); return null }
export const icon_property_bytes = (buffers) => {
  const valid = buffers.filter((b) => b?.width > 0 && b?.height > 0 && b.bytes instanceof Uint8Array); if (valid.length === 0) return null; const out = new Uint8Array(valid.reduce((sum, b) => sum + 8 + b.width * b.height * 4, 0)); const view = new DataView(out.buffer); let offset = 0; for (const buffer of valid) {
    view.setUint32(offset, buffer.width, true); view.setUint32(offset + 4, buffer.height, true); offset += 8; const stride = buffer.stride > 0 ? buffer.stride : buffer.width * 4; for (let row = 0; row < buffer.height; row++) {
      out.set(buffer.bytes.subarray(row * stride, row * stride + buffer.width * 4), offset); offset += buffer.width * 4 } }
  return out }
export const apply_icon_buffers = (state, window, buffers) => {
  if (window === null || window === undefined) return null; const bytes = icon_property_bytes(buffers); if (bytes === null) return delete_prop(state, window, '_NET_WM_ICON'); property_of(state, window, '_NET_WM_ICON', 'CARDINAL', 32, bytes); return bytes }
export const apply_icon_name = (state, window, name) => {
  if (window === null || window === undefined) return null; const text = String(name ?? ''); if (text === '') return delete_prop(state, window, '_NET_WM_ICON_NAME'); return property_of(state, window, '_NET_WM_ICON_NAME', 'UTF8_STRING', 8, encoder.encode(text)) }
const icon_of = (entry) => {
  if (entry.icon === undefined || entry.icon === null) entry.icon = { name: '', buffers: new Map() }
  return entry.icon }
export const apply_icon_name_event = (state, entry, event) => {
  const icon = icon_of(entry); icon.name = event.text ?? ''; return apply_icon_name(state, entry.window, icon.name) }
export const apply_icon_buffer_event = (state, entry, event, bytes) => {
  const icon = icon_of(entry); if (event.b < 0) { icon.buffers.clear(); return apply_icon_buffers(state, entry.window, []) }; if (!(bytes instanceof Uint8Array) || !(event.width > 0) || !(event.height > 0)) return null; const scale = event.c > 0 ? event.c : 1; icon.buffers.set(`${event.width}x${event.height}@${scale}`, {
    width: event.width, height: event.height, stride: event.stride > 0 ? event.stride : event.width * 4, scale, format: event.format, bytes, })
  return apply_icon_buffers(state, entry.window, [...icon.buffers.values()]) }
const read_icon_bytes = async (commands, event) => {
  if (typeof commands?.buffer_copy !== 'function' || !(event.b >= 0) || !(event.width > 0) || !(event.height > 0)) return null; const shim = await load_shim().catch(the_null); if (shim === null) return null; const stride = event.width * 4; const size = stride * event.height; const pointer = await shim.alloc(size).catch(the_null); if (pointer === null) return null; const copied = await Promise.resolve(commands.buffer_copy(event.b, pointer, stride)).catch(the_error); const bytes = copied === 0 ? await shim.read_bytes(pointer, size).catch(the_null) : null; await shim.free(pointer).catch(the_null); return bytes }
export const handle_icon_event = async (state, entry, commands, event) =>
  apply_icon_buffer_event(state, entry, event, await read_icon_bytes(commands, event))

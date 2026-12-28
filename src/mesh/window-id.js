const WINDOW_ID = /^([^/\s]+)\/([^/\s]+)\/(0x[0-9a-fA-F]+)$/
const XID = /^0x[0-9a-fA-F]+$/
export const is_window_id = (value) => typeof value === 'string' && WINDOW_ID.test(value)
export const normalize_display = (display) => String(display ?? '').replace(/^:/, '').split('.')[0]
export const make_window_id = (host, display, xid) =>
  `${host}/${normalize_display(display)}/${String(xid ?? '').toLowerCase()}`
export const parse_window_id = (value) => {
  if (typeof value !== 'string') return null
  const match = WINDOW_ID.exec(value)
  if (match === null) return null
  const xid = Number.parseInt(match[3], 16)
  if (!Number.isSafeInteger(xid) || xid <= 0) return null
  return { host: match[1], display: match[2], xid, hex: match[3].toLowerCase() }
}
export const xid_text = (xid) => `0x${(xid >>> 0).toString(16)}`
export const is_xid = (value) => typeof value === 'string' && XID.test(value)

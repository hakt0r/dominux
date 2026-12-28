// xembed-visual — choose the tray dock's visual. The setup reply already lists
// every depth/visual; when the connection surface exposes that list the dock
// advertises a depth-32 TrueColor visual and creates its window with it.

const SETUP_MAGIC = 1
const HEADER_BYTES = 40
const DEPTH_ENTRY_BYTES = 8
const VISUAL_ENTRY_BYTES = 24
const TRUE_COLOR = 4
const ARGB_DEPTH = 32

const u16_at = (bytes, at) => bytes[at] | (bytes[at + 1] << 8)
const u32_at = (bytes, at) =>
  (bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24)) >>> 0

const pad4 = (length) => (4 - (length & 3)) & 3

const fail = (name) => ({ ok: false, error: new Error(`x11: invalid setup ${name}`), depths: [] })

export const parse_setup_depths = (reply) => {
  if (!(reply instanceof Uint8Array) || reply.length < HEADER_BYTES || reply[0] !== SETUP_MAGIC) {
    return fail('reply')
  }
  const vendor_length = u16_at(reply, 24)
  const formats = reply[29]
  const screens = reply[28]
  if (screens < 1) return fail('screen count')
  const screen = HEADER_BYTES + vendor_length + pad4(vendor_length) + formats * DEPTH_ENTRY_BYTES
  if (screen + HEADER_BYTES > reply.length) return fail('screen block')
  const count = reply[screen + 39]
  let at = screen + HEADER_BYTES
  const depths = []
  for (let index = 0; index < count; index += 1) {
    if (at + DEPTH_ENTRY_BYTES > reply.length) return fail('depth block')
    const depth = reply[at]
    const visuals = u16_at(reply, at + 2)
    at += DEPTH_ENTRY_BYTES
    const list = []
    for (let entry = 0; entry < visuals; entry += 1) {
      if (at + VISUAL_ENTRY_BYTES > reply.length) return fail('visual block')
      list.push(Object.freeze({
        id: u32_at(reply, at),
        class: reply[at + 4],
        bitsPerPixel: reply[at + 5],
        colormapEntries: u16_at(reply, at + 6),
        redMask: u32_at(reply, at + 8),
        greenMask: u32_at(reply, at + 12),
        blueMask: u32_at(reply, at + 16),
      }))
      at += VISUAL_ENTRY_BYTES
    }
    depths.push(Object.freeze({ depth, visuals: Object.freeze(list) }))
  }
  return { ok: true, depths: Object.freeze(depths) }
}

export const depth32_visual_of = (depths = []) => {
  const entry = (Array.isArray(depths) ? depths : []).find((item) => item?.depth === ARGB_DEPTH)
  if (entry === undefined) return 0
  const visuals = Array.isArray(entry.visuals) ? entry.visuals : []
  const true_color = visuals.find((visual) => visual.class === TRUE_COLOR)
  const chosen = true_color ?? visuals[0]
  return chosen === undefined ? 0 : Number(chosen.id) >>> 0
}

export const tray_visual_of = ({ visual = 0, argb_visual = 0, setup = null, depths = null } = {}) => {
  const explicit = Number(argb_visual) >>> 0
  if (explicit !== 0) return explicit
  const listed = depths !== null ? depths : setup instanceof Uint8Array
    ? parse_setup_depths(setup).depths
    : []
  const chosen = depth32_visual_of(listed)
  return chosen !== 0 ? chosen : Number(visual) >>> 0
}

export const resolve_tray_visual = (options = {}) => {
  const root = Number(options.visual) >>> 0
  const chosen = tray_visual_of(options)
  const argb = chosen !== 0 && chosen !== root
  return Object.freeze({
    visual: chosen !== 0 ? chosen : root,
    depth: argb ? ARGB_DEPTH : Number(options.depth) || 0,
    argb,
  })
}

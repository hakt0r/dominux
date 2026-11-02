// shared parsing and delivery helpers for the core request handlers.

import { CW, EVENT_MASK } from 'rt:x11/server/protocol/opcodes.js'
import { free_resource } from '../resources.js'
import { destroy_damage } from '../damage.js'

export const client_of = (state, record) =>
  state.clients.find((client) => client.id === record?.owner) ?? null

export const has_redirect = (state, window, client) => {
  const masks = window?.attributes?.eventMasks
  if (masks === undefined) return false
  for (const [owner, mask] of masks) {
    if (client !== undefined && owner === client.id) continue
    if ((mask & EVENT_MASK.SubstructureRedirect) !== 0) return true
  }
  return false
}

const flag = (slot) => (slot & 0xff) !== 0
const low8 = (slot) => slot & 0xff
const low16 = (slot) => slot & 0xffff
export const signed16 = (slot) => (slot << 16) >> 16

/**
 * Read a CW value list in exact bit order. Every entry occupies a CARD32 slot
 * on the wire, regardless of the attribute's actual width.
 */
export const read_cw_values = (r, mask) => {
  const values = {}
  if (mask & CW.BackPixmap) values.backgroundPixmap = r.u32()
  if (mask & CW.BackPixel) values.backgroundPixel = r.u32()
  if (mask & CW.BorderPixmap) values.borderPixmap = r.u32()
  if (mask & CW.BorderPixel) values.borderPixel = r.u32()
  if (mask & CW.BitGravity) values.bitGravity = low8(r.u32())
  if (mask & CW.WinGravity) values.winGravity = low8(r.u32())
  if (mask & CW.BackingStore) values.backingStore = low8(r.u32())
  if (mask & CW.BackingPlanes) values.backingPlanes = r.u32()
  if (mask & CW.BackingPixel) values.backingPixel = r.u32()
  if (mask & CW.OverrideRedirect) values.overrideRedirect = flag(r.u32())
  if (mask & CW.SaveUnder) values.saveUnder = flag(r.u32())
  if (mask & CW.EventMask) values.eventMask = r.u32()
  if (mask & CW.DontPropagate) values.dontPropagate = low16(r.u32())
  if (mask & CW.Colormap) values.colormap = r.u32()
  if (mask & CW.Cursor) values.cursor = r.u32()
  return values
}

export const read_string = (r, length) => {
  const value = r.string8(length)
  r.align()
  return value
}

export const free_window_damage = (state, id) => {
  for (const [key, record] of [...state.damage]) {
    if (record.drawable === id) destroy_damage(state, key)
  }
}

export const free_window_pixmap = (state, window) => {
  if (typeof window.pixmap === 'number') free_resource(state, window.pixmap)
  window.pixmap = null
}



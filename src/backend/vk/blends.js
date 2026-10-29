// blends — resolve RENDER PictOps to the fixed-function blend table.

import { BLENDS } from './consts.js'

const VARIANT_PREFIXES = Object.freeze(['disjoint_', 'conjoint_'])

export const DEST_READ_OPS = Object.freeze(['saturate'])

export const ADVANCED_OPS = Object.freeze([
  'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color_dodge', 'color_burn',
  'hard_light', 'soft_light', 'difference', 'exclusion', 'hsl_hue', 'hsl_saturation',
  'hsl_color', 'hsl_luminosity',
])

const variant_of = (op) => {
  const prefix = VARIANT_PREFIXES.find((entry) => op.startsWith(entry))
  if (prefix === undefined) return null
  return { prefix, base: op.slice(prefix.length) }
}

const plain = (op) => {
  const entry = BLENDS[op]
  return entry === undefined ? null : { key: op, entry }
}

export const resolve_blend = (op, { disjoint = false } = {}) => {
  const variant = variant_of(op)
  if (variant === null) return plain(op)
  return disjoint ? plain(variant.base) : null
}

export const blend_error = (op) => {
  const variant = variant_of(op)
  const base = variant === null ? op : variant.base
  if (DEST_READ_OPS.includes(base)) {
    return `dominux: pict op "${op}" needs a destination-read pass; it has no Vulkan fixed-function blend`
  }
  if (variant !== null) {
    return `dominux: pict op "${op}" is only reducible to "${base}" when the client guarantees disjoint geometry`
  }
  if (ADVANCED_OPS.includes(base)) {
    return `dominux: pict op "${op}" is not a Porter-Duff fixed-function blend`
  }
  return `dominux: unknown pict op "${op}"`
}

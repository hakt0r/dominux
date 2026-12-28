// scale — session scale in 120ths and the logical/pixel conversion helpers.

import { milli_for_output, sixths_from_milli } from '../display.js'

const BASE_DPI = 96
const MM_PER_INCH = 25.4
const SCALE_BASE = 120
export const MIN_SCALE = 60
export const MAX_SCALE = 360

export const clamp_scale = (value) => Math.max(MIN_SCALE, Math.min(MAX_SCALE, Math.round(value)))

export const screen_dpi = (state) => {
  const width = state?.screen?.width ?? 0
  const mmWidth = state?.screen?.mmWidth ?? 0
  return width > 0 && mmWidth > 0 ? (width * MM_PER_INCH) / mmWidth : BASE_DPI
}

const live_milli = (state) => {
  const milli = Number(state?.scale?.milli)
  return Number.isFinite(milli) && milli > 0 ? milli : null
}

export const session_scale = (state) => {
  const milli = live_milli(state)
  if (milli !== null) return clamp_scale((milli * SCALE_BASE) / 1000)
  const configured = Number(state?.config?.dpi)
  const dpi = Number.isFinite(configured) && configured > 0 ? configured : screen_dpi(state)
  return clamp_scale((dpi / BASE_DPI) * SCALE_BASE)
}

const explicit_scale = (head) => {
  const fractional = Number(head?.fractionalScale ?? head?.scale120)
  if (Number.isFinite(fractional) && fractional > 0) return clamp_scale(fractional)
  const integer = Number(head?.scale)
  if (Number.isFinite(integer) && integer > 0) {
    return clamp_scale(integer <= 10 ? integer * SCALE_BASE : integer)
  }
  return null
}

export const head_scale = (state, head) => {
  const explicit = explicit_scale(head)
  if (explicit !== null) return explicit
  const scale = state?.scale ?? state?.displayScale ?? null
  const has_milli = scale !== null && Number.isFinite(Number(scale?.milli)) && Number(scale.milli) > 0
  const configured = has_milli || scale?.outputs !== undefined || Number.isFinite(Number(scale?.fallback))
  if (!configured) return session_scale(state)
  const base_milli = has_milli ? Number(scale.milli) : (session_scale(state) * 1000) / SCALE_BASE
  const keys = [head?.name, head?.outputId, String(head?.outputId ?? ''), head?.id]
  return clamp_scale(sixths_from_milli(milli_for_output(scale, keys, base_milli)))
}

export const output_scale = (state, scale120 = null) => {
  const resolved = scale120 === null
    ? (live_milli(state) !== null ? sixths_from_milli(live_milli(state)) : session_scale(state))
    : clamp_scale(scale120)
  return Math.max(1, Math.ceil(resolved / SCALE_BASE))
}

export const logical_to_pixels = (value, scale120) =>
  Math.round((Number(value) * clamp_scale(scale120)) / SCALE_BASE)

export const pixels_to_logical = (value, scale120) =>
  Math.round((Number(value) * SCALE_BASE) / clamp_scale(scale120))

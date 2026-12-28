// scale — the live UI scale the server publishes. One file on disk says how big
// everything should be; the server re-reads it between ticks and tells both
// worlds: XSETTINGS for X toolkits, preferred_scale for Wayland clients.

import { display_path, read_display, scale_of } from '../display.js'
import { apply_wayland_scale } from '../wayland/index.js'

const CHECK_MS = 200
const the_zero = () => 0
// In magnify mode the compositor scales every window, so a client that also
// scaled itself would be doubled. It is told 1x and left alone.
const CLIENT_SCALE = Object.freeze({ milli: 1000, dpi: 96, at: 0 })

const signature_of = (scale) => {
  const outputs = Object.entries(scale?.outputs ?? {}).sort(([left], [right]) => left.localeCompare(right))
  return JSON.stringify([scale?.milli, scale?.fallback ?? null, outputs])
}

export const create_scale_control = ({
  state,
  path = display_path(),
  now = Date.now,
  read = read_display,
  wayland = apply_wayland_scale,
  check_ms = CHECK_MS,
} = {}) => {
  let checked = 0
  let milli = 0
  let signature = ''

  const publish = async (scale) => {
    milli = scale.milli
    signature = signature_of(scale)
    state.displayScale = scale
    state.scale = state.view?.active === true ? CLIENT_SCALE : scale
    const applied = state.xsettings?.apply?.(state.scale) ?? false
    const surfaces = await Promise.resolve().then(() => wayland(state)).catch(the_zero)
    return { scale, applied, surfaces }
  }

  const start = async () => publish(await read(path))

  const tick = async () => {
    if (now() - checked < check_ms) return null
    checked = now()
    const scale = await read(path)
    return signature_of(scale) === signature ? null : publish(scale)
  }

  return { start, tick, publish, get milli() { return milli } }
}

export const current_scale = (state) => state.scale ?? scale_of(1000)

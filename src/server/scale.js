import { fileSignal } from 'rt:io'
import { display_path, read_display, scale_of } from '../display.js'
import { apply_wayland_scale } from '../wayland/index.js'
import { noop, as_zero } from '../async.js'
const CLIENT_SCALE = Object.freeze({ milli: 1000, dpi: 96, at: 0 })
const signature_of = (scale) =>
  JSON.stringify([
    scale?.milli,
    scale?.fallback ?? null,
    Object.entries(scale?.outputs ?? {}).sort(([left], [right]) => left.localeCompare(right)),
  ])
const open_watch = (watch, path) => {
  if (typeof watch !== 'function') return null
  try {
    return watch(path)
  } catch {
    return null
  }
}
const subscribe_watch = (source, notify) => {
  if (source === null || source === undefined || typeof source.subscribe !== 'function') return noop
  try {
    return source.subscribe(notify)
  } catch {
    return noop
  }
}
export const create_scale_control = (
  {
    state,
    path = display_path(),
    read = read_display,
    wayland = apply_wayland_scale,
    watch = fileSignal,
  } = {},
) => {
  let milli = 0, signature = '', dirty = false, watching = false, stop_watch = null
  const publish = async (scale) => {
    milli = scale.milli
    signature = signature_of(scale)
    state.displayScale = scale
    state.scale = state.view?.active === true ? CLIENT_SCALE : scale
    const applied = state.xsettings?.apply?.(state.scale) ?? false
    const surfaces = await Promise.resolve().then(() => wayland(state)).catch(as_zero)
    return { scale, applied, surfaces }
  }
  const refresh = async () => {
    const scale = await read(path)
    return signature_of(scale) === signature ? null : publish(scale)
  }
  const arm = () => {
    if (watching) return null
    watching = true
    const source = open_watch(watch, path)
    if (source === null) return null
    state.scaleWake = source
    let first = true
    stop_watch = subscribe_watch(source, () => {
      if (first) {
        first = false
        return
      }
      dirty = true
    })
    return null
  }
  const start = async () => {
    arm()
    return publish(await read(path))
  }
  const tick = async () => {
    if (!dirty && state.scaleWake !== undefined) return null
    dirty = false
    return refresh()
  }
  const dispose = () => {
    if (typeof stop_watch === 'function') stop_watch()
    stop_watch = null
  }
  return {
    start,
    tick,
    publish,
    dispose,
    get milli() {
      return milli
    },
  }
}
export const current_scale = (state) => state.scale ?? scale_of(1000)

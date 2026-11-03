const GAUGE_PITCH_RATIO = 28 / 24
const GAUGE_MIN_PITCH = 20
const GAUGE_BLEND = 1.2
const EVEN_RADIUS = 0.29
const EVEN_HALF = 0.105
const ODD_RADIUS = 0.17
const ODD_HALF = 0.021

export const gauge_pitch = (height) => Math.max(GAUGE_MIN_PITCH, Math.round(height * GAUGE_PITCH_RATIO))

export const gauge_zone = (count, height) => (count === 0 ? 0 : Math.ceil(count / 2) * gauge_pitch(height))

const even = (index) => (index & 1) === 0

export const gauge_center = (index, height, right) => {
  const pitch = gauge_pitch(height)
  return {
    index,
    x: right - pitch * Math.floor(index / 2) - pitch / 2,
    y: height / 2 - 0.5,
    radius: height * (even(index) ? EVEN_RADIUS : ODD_RADIUS),
    half: height * (even(index) ? EVEN_HALF : ODD_HALF),
  }
}

export const gauge_centers = (count, height, right) =>
  Array.from({ length: count }, (unused, index) => gauge_center(index, height, right))

const nearer = (distance, slot, best) => best === null || Math.abs(distance - slot.radius) < Math.abs(distance - best.radius)

export const gauge_hit = (slots, x, y) => {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  let best = null
  for (const slot of slots) {
    const distance = Math.hypot(x - slot.x, slot.y - y)
    if (Math.abs(distance - slot.radius) > slot.half + GAUGE_BLEND) continue
    if (nearer(distance, slot, best)) best = slot
  }
  return best
}

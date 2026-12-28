const GAUGE_PITCH_RATIO = 28 / 24, GAUGE_BLEND = 1.2
export const gauge_pitch = (height) => Math.max(20, Math.round(height * GAUGE_PITCH_RATIO))
export const gauge_zone = (count, height) => (count === 0 ? 0 : Math.ceil(count / 2) * gauge_pitch(height))
const even = (index) => (index & 1) === 0
export const gauge_center = (index, height, right) => {
  const pitch = gauge_pitch(height)
  return {
    index,
    x: right - pitch * Math.floor(index / 2) - pitch / 2,
    y: height / 2 - 0.5,
    radius: height * (even(index) ? 0.29 : 0.17),
    half: height * (even(index) ? 0.105 : 0.021),
  }
}
export const gauge_centers = (count, height, right) =>
  Array.from({ length: count }, (_, index) => gauge_center(index, height, right))
export const gauge_hit = (slots, x, y) => {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  let best = null
  for (const slot of slots) {
    const distance = Math.hypot(x - slot.x, slot.y - y)
    if (Math.abs(distance - slot.radius) > slot.half + GAUGE_BLEND) continue
    if (best === null || Math.abs(distance - slot.radius) < Math.abs(distance - best.radius)) best = slot
  }
  return best
}

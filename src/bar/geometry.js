export const GAUGE_RADIUS_RATIO = 0.32, GAUGE_HALF_RATIO = 0.07
export const PROVIDER_RING_RATIO = GAUGE_RADIUS_RATIO, PROVIDER_HALF_RATIO = GAUGE_HALF_RATIO
export const NOTIFY_RING_RATIO = 0.48, NOTIFY_HALF_RATIO = 0.025
const GAUGE_PITCH_RATIO = 1, GAUGE_BLEND = 1.2
export const gauge_pitch = (height) =>
  Math.max(20, Math.round(height * GAUGE_PITCH_RATIO / 2) * 2)
export const gauge_radius = (height) => height * GAUGE_RADIUS_RATIO
export const gauge_half = (height) => Math.max(1, height * GAUGE_HALF_RATIO)
export const gauge_zone = (count, height) => (count === 0 ? 0 : count * gauge_pitch(height))
export const gauge_center = (index, height, left) => ({
  index,
  x: left + gauge_pitch(height) * (index + 0.5),
  y: height / 2 - 0.5,
  radius: gauge_radius(height),
  half: gauge_half(height),
})
export const gauge_centers = (count, height, left) =>
  Array.from({ length: count }, (_, index) => gauge_center(index, height, left))
export const provider_ring_half = (height) => Math.max(1, height * PROVIDER_HALF_RATIO)
export const provider_ring_radius = (height) => height * PROVIDER_RING_RATIO
export const provider_ring_reach = (height) =>
  Math.ceil(provider_ring_radius(height) + provider_ring_half(height) + 1)
export const notify_ring_half = (height) => Math.max(1, Math.round(height * NOTIFY_HALF_RATIO))
export const notify_ring_reach = (size, height) =>
  Math.ceil(size * NOTIFY_RING_RATIO + notify_ring_half(height) + 1)
export const gauge_hit = (slots, x, y) => {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  let best = null, nearest = Infinity
  for (const slot of slots) {
    const distance = Math.hypot(x - slot.x, y - slot.y), reach = slot.radius + slot.half + GAUGE_BLEND
    if (distance > reach || distance >= nearest) continue
    best = slot
    nearest = distance
  }
  return best
}

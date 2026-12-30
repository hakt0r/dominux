const MAX_PERCENT = 150
const finite = (value) => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}
export const clamp_percent = (value) => Math.max(0, Math.min(MAX_PERCENT, Math.round(finite(value))))
export const percent_of = (linear) => Math.round(Math.cbrt(Math.max(0, finite(linear))) * 100)
export const volume_of = (percent) => (clamp_percent(percent) / 100) ** 3

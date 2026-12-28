export const clamp = (value, low, high) => Math.max(low, Math.min(high, value))
export const clamp01 = (value) => clamp(Number(value) || 0, 0, 1)

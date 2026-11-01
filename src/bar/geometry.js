const GAUGE_PITCH_RATIO = 28 / 24
const GAUGE_MIN_PITCH = 20

export const gauge_pitch = (height) => Math.max(GAUGE_MIN_PITCH, Math.round(height * GAUGE_PITCH_RATIO))

export const gauge_zone = (count, height) => (count === 0 ? 0 : Math.ceil(count / 2) * gauge_pitch(height))

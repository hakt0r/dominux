export const the_error = (error) => error
export const noop = () => {}
export const the_null = () => null

export const safe_call = (call) => Promise.resolve().then(call).catch(the_error)

export const positive_int = (value, fallback) =>
  Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback

export const non_negative_int = (value, fallback) =>
  Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback

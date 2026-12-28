export const DEFAULT_RECONNECT = Object.freeze({ initialMs: 250, factor: 2, maxMs: 5000, maxAttempts: 0 })
const positive_of = (value, fallback, allow_zero = false) => {
  const number = Number(value)
  return !Number.isFinite(number) || number < 0 || (!allow_zero && number === 0) ? fallback : number
}
const source_of = (options) => {
  const raw = options?.reconnect ?? options?.auto_reconnect ?? null
  return raw === null || raw === undefined || raw === false ? null : typeof raw === 'object' ? raw : {}
}
export const reconnect_options = (options = {}) => {
  const source = source_of(options)
  if (source === null) return null
  const initial = [
    ...['initialMs', 'initial_ms', 'delayMs', 'delay_ms', 'retryMs', 'retry_ms'].map((key) => source[key]),
    options.reconnect_initial_ms,
  ]
    .find((value) => value !== undefined && value !== null)
  const max = [...['maxMs', 'max_ms', 'maximumMs', 'maximum_ms'].map((key) => source[key]), options.reconnect_max_ms]
    .find((value) => value !== undefined && value !== null)
  return {
    initialMs: positive_of(initial, DEFAULT_RECONNECT.initialMs),
    factor: positive_of(source.factor ?? source.reconnect_factor, DEFAULT_RECONNECT.factor),
    maxMs: positive_of(max, DEFAULT_RECONNECT.maxMs),
    maxAttempts: Math.max(
      0,
      Math.floor(positive_of(source.maxAttempts ?? source.attempts, DEFAULT_RECONNECT.maxAttempts, true)),
    ),
  }
}
export const reconnect_delay = (policy, attempt) => {
  const base = policy?.initialMs ?? DEFAULT_RECONNECT.initialMs
  const factor = policy?.factor ?? DEFAULT_RECONNECT.factor
  const maximum = policy?.maxMs ?? DEFAULT_RECONNECT.maxMs
  return Math.min(base * Math.pow(factor, Math.max(0, attempt - 1)), maximum)
}
export const reconnect_exhausted = (policy, attempt) =>
  policy?.maxAttempts !== undefined && policy.maxAttempts > 0 && attempt > policy.maxAttempts

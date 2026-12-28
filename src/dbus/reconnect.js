export const DEFAULT_RECONNECT = Object.freeze({
  initialMs: 250,
  factor: 2,
  maxMs: 5000,
  maxAttempts: 0,
})

const positive_of = (value, fallback, allow_zero = false) => {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  if (number < 0 || (!allow_zero && number === 0)) return fallback
  return number
}

const source_of = (options) => {
  const raw = options?.reconnect ?? options?.auto_reconnect ?? null
  if (raw === null || raw === undefined || raw === false) return null
  return typeof raw === 'object' ? raw : {}
}

export const reconnect_options = (options = {}) => {
  const source = source_of(options)
  if (source === null) return null
  return {
    initialMs: positive_of(
      source.initialMs ?? source.initial_ms ?? source.delayMs ?? source.delay_ms ?? source.retryMs ?? source.retry_ms ?? options.reconnect_initial_ms,
      DEFAULT_RECONNECT.initialMs,
    ),
    factor: positive_of(source.factor ?? source.reconnect_factor, DEFAULT_RECONNECT.factor),
    maxMs: positive_of(
      source.maxMs ?? source.max_ms ?? source.maximumMs ?? source.maximum_ms ?? options.reconnect_max_ms,
      DEFAULT_RECONNECT.maxMs,
    ),
    maxAttempts: Math.max(0, Math.floor(positive_of(source.maxAttempts ?? source.attempts, DEFAULT_RECONNECT.maxAttempts, true))),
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

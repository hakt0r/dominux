import { env as runtime_env } from 'rt:io'
export const text_of = (value) => String(value ?? '').trim()
export const WAIT_MS = 8
export const RETRY_MS = 500
export const MAX_RETRY_MS = 30_000
export const wait_signal = (
  signal,
) => (signal?.aborted === true
  ? Promise.resolve()
  : new Promise((resolve) => signal?.addEventListener?.('abort', resolve, { once: true })))
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
export const read_var = (ctx, options, key) => {
  const from_options = options.env?.[key]
  if (from_options !== undefined && from_options !== null) return from_options
  const from_ctx = ctx.env?.[key]
  if (from_ctx !== undefined && from_ctx !== null) return from_ctx
  return runtime_env(key)
}
export const retry_delay = (failures) => Math.min(MAX_RETRY_MS, RETRY_MS * 2 ** Math.min(failures, 8))

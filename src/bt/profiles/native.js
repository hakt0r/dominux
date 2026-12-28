import { DXBT } from '../../backend/bt.js'
import { attempt } from '../../async.js'
export const sleep = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
export const is_again = (error) => error?.code === DXBT.AGAIN
export const ok_or_error = (result, what, prefix = 'bt') => {
  if (result instanceof Error) return result
  const value = typeof result === 'bigint' ? Number(result) : result
  if (typeof value === 'number' && value < 0) {
    const error = new Error(`${prefix}: ${what} failed (${value})`)
    error.code = value
    return error
  }
  return null
}
export const native_invoke = (native, prefix = 'bt') => async (name, ...args) => {
  if (native === null || native === undefined || typeof native[name] !== 'function') {
    return new Error(`${prefix}: native ${name} is unavailable`)
  }
  return attempt(() => native[name](...args))
}
export const native_wait = async (native) => {
  if (native !== null && typeof native.dispatch === 'function') {
    await attempt(() => native.dispatch(10))
    return
  }
  await sleep(1)
}

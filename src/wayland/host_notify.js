import { noop } from '../async.js'
export const notify_host = (host, name, ...args) => {
  if (typeof host?.call !== 'function') return null
  const result = host.call(name, ...args)
  if (result !== null && typeof result?.catch === 'function') result.catch(noop)
  return result
}

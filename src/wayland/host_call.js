import { the_error } from '../async.js'
export const call_host = (host, name, ...args) => {
  if (typeof host?.call === 'function') return Promise.resolve(host.call(name, ...args)).catch(the_error)
  if (typeof host?.[name] === 'function') return Promise.resolve(host[name](...args)).catch(the_error)
  return Promise.resolve(0)
}

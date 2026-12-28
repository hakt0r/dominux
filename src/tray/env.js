import { env as runtime_env } from 'rt:io'
export const read_env = (source, key) => {
  if (typeof source === 'function') return source(key)
  if (source !== undefined && source !== null && typeof source === 'object') return source[key]
  return source === undefined ? runtime_env(key) : null
}
export const strip_slash = (path) => path.replace(/\/+$/, '')

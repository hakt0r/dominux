import { attempt } from '../../async.js'
export const call_engine = async (engine, name, ...args) => {
  if (engine === null || engine === undefined || typeof engine[name] !== 'function') {
    return name === 'sinks' || name === 'sources' || name === 'devices' ? [] : null
  }
  return attempt(() => engine[name](...args))
}
export const call_engine_list = async (engine, name) => {
  if (engine === null || engine === undefined || typeof engine[name] !== 'function') return []
  const value = await attempt(() => engine[name]())
  return value instanceof Error ? [] : (Array.isArray(value) ? value : [])
}

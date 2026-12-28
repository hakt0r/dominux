import { attempt } from '../../async.js'
export const method = (input, output, handler) => ({ in: input, out: output, handler })
export const prop = (signature, get, set) => (set === undefined ? { signature, get } : { signature, get, set })
export const invoke_method = (fn, missing, args = []) =>
  typeof fn === 'function' ? attempt(() => fn(...args)) : Promise.resolve(missing())

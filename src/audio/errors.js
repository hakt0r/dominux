import { as_error } from '../async.js'
export const try_call = (fn) => {
  try {
    return fn()
  } catch (error) {
    return as_error(error)
  }
}
export const parse_json = (text) => try_call(() => JSON.parse(text))

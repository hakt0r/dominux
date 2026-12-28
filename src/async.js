export const the_error = (error) => error
export const the_null = () => null
export const noop = () => {}
export const as_empty = () => ''
export const as_zero = () => 0
export const as_minus_one = () => -1
export const as_false = () => false
export const as_true = () => true
export const as_empty_array = () => []
export const as_empty_object = () => ({})
export const as_error = (error) => (error instanceof Error ? error : new Error(String(error)))
export const handler_for = (value) => () => value
export const attempt = (fn) => Promise.resolve().then(fn).catch(the_error)
export const attempt_or = (fn, value) => Promise.resolve().then(fn).catch(handler_for(value))

export const the_error = (error) => error
export const the_null = () => null
export const noop = () => {}
export const attempt = (fn) => Promise.resolve().then(fn).catch(the_error)

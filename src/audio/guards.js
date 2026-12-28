export const is_object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
export const is_u32 = (value) => Number.isInteger(value) && value >= 0 && value <= 0xffffffff
export const nonempty = (value) => (typeof value === 'string' && value !== '' ? value : '')
export const strip = (path) => path.replace(/\/+$/, '')
export const finite = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0)
export const has_functions = (target, names) =>
  target !== null && target !== undefined && names.every((name) => typeof target[name] === 'function')

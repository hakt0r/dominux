export const is_object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
export const is_text = (value) => typeof value === 'string' && value.trim() !== ''
export const is_int = (value) => Number.isInteger(value)
export const is_uint = (value) => Number.isInteger(value) && value >= 0
export const unique = (items) => [...new Set(items)]

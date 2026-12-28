const is_variant = (value) =>
  value !== null && typeof value === 'object' && typeof value.signature === 'string' && 'value' in value

export const variant_value = (value) => (is_variant(value) ? value.value : value)

export const option_map = (options) => {
  if (options instanceof Map) return options
  if (options !== null && typeof options === 'object') return new Map(Object.entries(options))
  return new Map()
}

export const option_get = (options, name) => variant_value(option_map(options).get(name))

export const as_bytes = (value) => {
  if (value instanceof Uint8Array) return value
  if (Array.isArray(value)) return Uint8Array.from(value)
  return null
}

export const as_text = (value, fallback = '') => (typeof value === 'string' ? value : fallback)

export const as_bool = (value, fallback = false) => (typeof value === 'boolean' ? value : fallback)

export const as_uint = (value, fallback = null) => {
  const number = Number(value)
  return Number.isInteger(number) && number >= 0 ? number : fallback
}

export const as_list = (value) => (Array.isArray(value) ? value : [])

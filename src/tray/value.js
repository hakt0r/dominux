export const text_of = (value) => String(value ?? '').trim()
export const raw_text_of = (value) => String(value ?? '')
export const variant = (signature, value) => ({ signature, value })
export const unwrap_variant = (value) => {
  if (value instanceof Map && value.has('value')) return value.get('value')
  if (value !== null && typeof value === 'object' && !Array.isArray(value) && 'value' in value) return value.value
  return value
}
export const prop_value = (props, name) => {
  if (props instanceof Map) return unwrap_variant(props.get(name))
  return props !== null && typeof props === 'object' ? unwrap_variant(props[name]) : undefined
}
export const has_prop = (props, name) => {
  if (props instanceof Map) return props.has(name)
  return props !== null && typeof props === 'object' ? Object.prototype.hasOwnProperty.call(props, name) : false
}
export const has_props = (props) => (props instanceof Map ? props.size > 0 : Object.keys(props ?? {}).length > 0)
export const first_of = (reply) => (Array.isArray(reply) ? reply[0] : reply)

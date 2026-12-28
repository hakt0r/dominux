export const ADDRESS_PATTERN = /^[0-9a-f]{2}(?::[0-9a-f]{2}){5}$/i
export const normalize_address = (value) => {
  if (typeof value !== 'string') return null
  const text = value.trim().toUpperCase()
  return ADDRESS_PATTERN.test(text) ? text : null
}
export const as_address_input = (input) => (typeof input === 'string' ? { address: input } : (input ?? {}))

const GUID_PATTERN = /^[0-9a-fA-F]{32}$/
export const is_valid_guid = (text) => typeof text === 'string' && GUID_PATTERN.test(text)
export const new_guid = (options = {}) => {
  const source = options.crypto ?? globalThis.crypto
  if (source === null || source === undefined || typeof source.getRandomValues !== 'function') {
    return new Error('dbusd: no crypto source available for guid generation')
  }
  const bytes = new Uint8Array(16)
  source.getRandomValues(bytes)
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

export const random_bytes = (count) => {
  const bytes = new Uint8Array(count)
  globalThis.crypto.getRandomValues(bytes)
  return bytes
}
export const random_suffix = () => [...random_bytes(6)].map((value) => value.toString(16).padStart(2, '0')).join('')

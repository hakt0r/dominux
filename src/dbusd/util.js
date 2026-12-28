export const the_error = (error) => error; export const the_null = () => null; export const noop = () => {}; export const safe_call = (call) => Promise.resolve().then(call).catch(the_error); export const positive_int = (value, fallback) => (Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback); export const non_negative_int = (value, fallback) => (Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback); export const concat_bytes = (parts) => {
  if (parts.length === 0) return new Uint8Array(0); if (parts.length === 1) return parts[0]; const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0)); let offset = 0; for (const part of parts) {
    out.set(part, offset); offset += part.length }
  return out }

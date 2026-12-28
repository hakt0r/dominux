import { readFile } from 'rt:io'
import { run_trimmed } from './exec.js'
import { LATEST_URL } from './paths.js'
import { attempt, the_error } from '../../src/async.js'
export const MANUAL_UPDATE_HINT = 'update manually with: curl -fsSL https://dominux.hktr.de/install.sh | sh'
const HEX = Array.from({ length: 256 }, (_, value) => value.toString(16).padStart(2, '0'))
const hex = (bytes) => {
  let out = ''
  for (const byte of bytes) out += HEX[byte]
  return out
}
const digest_bytes = (value) => {
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  return null
}
const subtle_hex = async (bytes, subtle) => {
  if (subtle?.digest === undefined) return null
  const digest = await attempt(() => subtle.digest('SHA-256', bytes))
  if (digest instanceof Error) return null
  const raw = digest_bytes(digest)
  return raw === null ? null : hex(raw)
}
const sha256sum_hex = async (path, runner) => {
  const text = await attempt(() => runner(['sha256sum', path]))
  if (text instanceof Error) return null
  return /^([0-9a-fA-F]{64})\s/.exec(String(text ?? '').trim())?.[1]?.toLowerCase() ?? null
}
export const sha256 = async (bytes) => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
export const sha256_file = async (path, options = {}) => {
  const bytes = await readFile(path).catch(the_error)
  if (bytes instanceof Error) return bytes
  const subtle = options.subtle !== undefined ? options.subtle : globalThis.crypto?.subtle,
    in_process = await subtle_hex(bytes, subtle)
  if (in_process !== null) return in_process
  const external = await sha256sum_hex(path, options.run_trimmed ?? run_trimmed)
  if (external !== null) return external
  const error = new Error(
    `cannot compute SHA-256 for ${path}: ops.op_web_digest is unavailable and sha256sum failed; ${MANUAL_UPDATE_HINT}`,
  )
  error.manual_update = true
  return error
}
export const fetch_json = async (url) => {
  const response = await fetch(url, { headers: { accept: 'application/json' }, timeoutMs: 30000 })
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`)
  return response.json()
}
export const read_latest = () => fetch_json(LATEST_URL),
  file_digests = (manifest) => new Map((manifest?.files ?? []).map((file) => [file.path, file.sha256]))

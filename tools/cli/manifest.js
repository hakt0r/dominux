// manifest — release metadata and the SHA-256 helpers the CLI verifies with.

import { readFile } from 'rt:io'
import { run_trimmed } from './exec.js'
import { LATEST_URL } from './paths.js'

export const MANIFEST_SCHEMA = 1

export const MANUAL_UPDATE_HINT = 'update manually with: curl -fsSL https://dominux.hktr.de/install.sh | sh'

const the_error = (error) => error
const the_null = () => null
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

const subtle_hex = (bytes, subtle) => {
  if (subtle?.digest === undefined) return Promise.resolve(null)
  return Promise.resolve().then(() => subtle.digest('SHA-256', bytes))
    .then((digest) => {
      const raw = digest_bytes(digest)
      return raw === null ? null : hex(raw)
    })
    .catch(the_null)
}

const sha256sum_hex = (path, runner) =>
  Promise.resolve().then(() => runner(['sha256sum', path]))
    .then((text) => /^([0-9a-fA-F]{64})\s/.exec(String(text ?? '').trim())?.[1]?.toLowerCase() ?? null)
    .catch(the_null)

export const sha256 = async (bytes) => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
export const sha256_text = (text) => sha256(new TextEncoder().encode(text))

export const sha256_file = async (path, options = {}) => {
  const bytes = await readFile(path).catch(the_error)
  if (bytes instanceof Error) return bytes
  const subtle = options.subtle !== undefined ? options.subtle : globalThis.crypto?.subtle
  const in_process = await subtle_hex(bytes, subtle)
  if (in_process !== null) return in_process
  const external = await sha256sum_hex(path, options.run_trimmed ?? run_trimmed)
  if (external !== null) return external
  const error = new Error(`cannot compute SHA-256 for ${path}: ops.op_web_digest is unavailable and sha256sum failed; ${MANUAL_UPDATE_HINT}`)
  error.manual_update = true
  return error
}

export const verify_file = async (path, expected) => {
  const actual = await sha256_file(path)
  return !(actual instanceof Error) && actual === String(expected).toLowerCase()
}

export const fetch_json = async (url) => {
  const response = await fetch(url, { headers: { accept: 'application/json' }, timeoutMs: 30000 })
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`)
  return response.json()
}

export const read_latest = () => fetch_json(LATEST_URL)

export const file_digests = (manifest) =>
  new Map((manifest?.files ?? []).map((file) => [file.path, file.sha256]))

// manifest — release metadata and the SHA-256 helpers the CLI verifies with.

import { readFile } from 'rt:io'
import { LATEST_URL } from './paths.js'

export const MANIFEST_SCHEMA = 1

const HEX = Array.from({ length: 256 }, (_, value) => value.toString(16).padStart(2, '0'))

const hex = (bytes) => {
  let out = ''
  for (const byte of bytes) out += HEX[byte]
  return out
}

export const sha256 = async (bytes) => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
export const sha256_text = (text) => sha256(new TextEncoder().encode(text))
export const sha256_file = async (path) => sha256(await readFile(path))

export const verify_file = async (path, expected) => {
  const actual = await sha256_file(path)
  return actual === String(expected).toLowerCase()
}

export const fetch_json = async (url) => {
  const response = await fetch(url, { headers: { accept: 'application/json' }, timeoutMs: 30000 })
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`)
  return response.json()
}

export const read_latest = () => fetch_json(LATEST_URL)

export const file_digests = (manifest) =>
  new Map((manifest?.files ?? []).map((file) => [file.path, file.sha256]))

// paths — install layout, XDG directories and the running version.

import { env, readFile } from 'rt:io'
import { Command } from 'rt:process'

const HOMEPAGE = 'https://dominux.hktr.de'
const the_null = () => null
const the_error = (error) => error

const home = () => env('HOME') ?? '/'
const xdg = (key, fallback) => env(key) ?? `${home()}/${fallback}`

const share_of_url = () => {
  const url = String(import.meta.url)
  const path = url.startsWith('file://') ? url.slice('file://'.length) : new URL('.', import.meta.url).pathname
  return path.replace(/\/tools\/cli\/[^/]*$/, '').replace(/\/tools\/cli\/?$/, '')
}

const roots = () => {
  const prefix = env('DOMINUX_ROOT')
  if (prefix !== null && prefix !== '') return { prefix, share: `${prefix}/share/dominux` }
  const share = share_of_url()
  return { prefix: share, share }
}

export const { prefix: PREFIX, share: SHARE } = roots()
export const SERVER_ENTRY = `${SHARE}/src/main.js`
export const TOOLS_ENTRY = `${SHARE}/tools/dominux.js`
export const SYSTEMD_DIR = `${SHARE}/systemd`
export const MANIFEST_PATH = `${SHARE}/manifest.json`

export const CONFIG_DIR = `${xdg('XDG_CONFIG_HOME', '.config')}/dominux`
export const STATE_DIR = `${xdg('XDG_STATE_HOME', '.local/state')}/dominux`
export const CACHE_DIR = `${xdg('XDG_CACHE_HOME', '.cache')}/dominux`
export const DATA_DIR = `${xdg('XDG_DATA_HOME', '.local/share')}/dominux`
export const RUNTIME_DIR = env('XDG_RUNTIME_DIR') ?? `/run/user/${env('UID') ?? '0'}`

export const HOMEPAGE_URL = HOMEPAGE
export const LATEST_URL = `${HOMEPAGE}/latest.json`

export const read_manifest = async () => {
  const text = await readFile(MANIFEST_PATH, { encoding: 'utf8' }).catch(the_null)
  if (text === null) return null
  const parsed = await Promise.resolve()
    .then(() => JSON.parse(text))
    .catch(the_error)
  return parsed instanceof Error ? null : parsed
}

async function version_from_source () {
  const text = await readFile(`${SHARE}/src/version.js`, { encoding: 'utf8' }).catch(the_null)
  const match = text === null ? null : text.match(/VERSION\s*=\s*'([^']+)'/)
  return match === null ? 'dev' : match[1]
}

export const VERSION = await read_manifest()
  .then((manifest) => manifest?.version ?? null)
  .then((version) => version ?? version_from_source())

export const self_exe = async () => {
  const bytes = await readFile('/proc/self/cmdline').catch(the_null)
  if (bytes !== null) {
    const end = bytes.indexOf(0)
    const exe = new TextDecoder().decode(bytes.subarray(0, end === -1 ? bytes.length : end))
    if (exe.startsWith('/')) return exe
  }
  return env('DOMINUX_JSREX') ?? 'jsrex'
}

export const is_tty = async () => {
  const result = await new Command('sh', {
    args: ['-c', 'test -t 0'],
    stdin: 'inherit',
    stdout: 'null',
    stderr: 'null',
  }).status().catch(the_error)
  return result instanceof Error ? false : result.success === true
}

export const terminal_size = async () => {
  const env_size = () => {
    const rows = Number(env('LINES'))
    const columns = Number(env('COLUMNS'))
    return rows > 0 && columns > 0 ? { rows, columns } : null
  }
  const result = await new Command('stty', {
    args: ['size'],
    stdin: 'inherit',
    stdout: { encoding: 'utf8' },
    stderr: 'null',
  }).output().catch(the_error)
  if (!(result instanceof Error) && result.success) {
    const [rows, columns] = String(result.stdout).trim().split(/\s+/).map(Number)
    if (rows > 0 && columns > 0) return { rows, columns }
  }
  return env_size() ?? { rows: 24, columns: 80 }
}

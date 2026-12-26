// layout — the on-disk install layout shared by install, update and doctor.

import { readFile, writeFile, readDir, stat, mkdir, chmod, rename, remove, env } from 'rt:io'
import { run, run_trimmed } from './exec.js'
import { sha256_file, file_digests } from './manifest.js'
import { DATA_DIR } from './paths.js'

export const TREE_ITEMS = Object.freeze(['src', 'scripts', 'tools', 'systemd', 'docs', 'contrib', 'LICENSE', 'README.md'])
export const MANIFEST_NAME = 'manifest.json'
export const SERVER_BINARY = 'dominux-server'

const EMBEDDED_URL = 'file:///__jsrex__'
const HERE = new URL('.', import.meta.url).pathname

const the_error = (error) => error
const the_null = () => null

const dirname = (path) => path.replace(/\/[^/]*$/, '')

const url_root = () => HERE.replace(/\/tools\/cli\/?$/, '')
const share_from_root = (root) => `${root}/share/dominux`

export const is_compiled = () => String(import.meta.url).startsWith(EMBEDDED_URL)

const proc_exe = async () => {
  const pid = await self_pid()
  const target = pid > 0 ? await run_trimmed(['readlink', '-f', `/proc/${pid}/exe`]) : null
  if (target !== null && target !== '') return target
  const maps = await readFile('/proc/self/maps', { encoding: 'utf8' }).catch(the_null)
  if (maps === null) return null
  for (const line of String(maps).split('\n')) {
    const match = /\s(\/[^\s]+)$/.exec(line)
    if (match !== null) return match[1].replace(/ \(deleted\)$/, '')
  }
  return null
}

// A compiled install has no share/ tree at all, so a DOMINUX_ROOT that names one
// (the systemd unit's, or the source wrapper's) must not shadow the embedded
// assets: the wallpaper and the theme would resolve to paths that do not exist.
const resolve_source = async () => {
  const prefix = env('DOMINUX_ROOT')
  if (prefix !== null && prefix !== '' && await is_directory(share_from_root(prefix))) {
    return { prefix, share: share_from_root(prefix) }
  }
  if (!is_compiled()) return { prefix: null, share: url_root() }
  const exe = await proc_exe()
  const root = exe === null ? null : dirname(dirname(exe))
  const info = root === null ? null : await stat_of(share_from_root(root))
  if (info === null || info instanceof Error) return { prefix: null, share: url_root() }
  return { prefix: root, share: share_from_root(root) }
}

export const data_dir = (flags = {}) => flags.prefix ?? DATA_DIR

export const flag_set = (flags, name) =>
  flags?.[name] === true || Object.prototype.hasOwnProperty.call(flags ?? {}, name)
export const versions_dir = (prefix) => `${prefix}/versions`
export const version_root = (prefix, version) => `${prefix}/versions/${version}`
export const current_link = (prefix) => `${prefix}/current`
export const share_root = (root) => `${root}/share/dominux`
export const manifest_file = (root) => `${share_root(root)}/${MANIFEST_NAME}`
export const bin_link = () => `${env('HOME') ?? '/'}/.local/bin/dominux`

export const root_of_share = (share = SOURCE_SHARE) => share.replace(/\/share\/dominux\/?$/, '')

export const is_directory = async (path) => {
  const info = await stat_of(path)
  return !(info instanceof Error) && info.is_dir === true
}

export const stat_of = (path) => Promise.resolve().then(() => stat(path)).catch(the_error)
export const list_of = (path) => Promise.resolve().then(() => readDir(path)).catch(the_error)

let self_pid_cache = null

export const self_pid = async () => {
  if (self_pid_cache !== null) return self_pid_cache
  const text = await readFile('/proc/self/stat', { encoding: 'utf8' }).catch(the_null)
  self_pid_cache = text === null ? 0 : Number(String(text).split(' ')[0]) || 0
  return self_pid_cache
}

const SOURCE = await resolve_source()

export const SOURCE_SHARE = SOURCE.share
export const SOURCE_PREFIX = SOURCE.prefix

export const exe_path = async () => {
  const exe = await proc_exe()
  if (exe !== null) return exe
  const cmdline = await readFile('/proc/self/cmdline', { encoding: 'utf8' }).catch(the_null)
  const argv0 = cmdline === null ? '' : String(cmdline).split('\0')[0]
  if (argv0.startsWith('/')) return argv0
  if (argv0 !== '') {
    const cwd = await run_trimmed(['pwd'])
    if (cwd !== null && cwd !== '') return `${cwd}/${argv0.replace(/^\.\//, '')}`
    return argv0
  }
  return env('DOMINUX_JSREX') ?? 'jsrex'
}

export const server_bin = async () => {
  const exe = await exe_path()
  const candidate = `${dirname(exe)}/${SERVER_BINARY}`
  return (await stat_of(candidate)) instanceof Error ? null : candidate
}

export const installed_lib_dir = async () => {
  const exe = await exe_path()
  const dir = `${dirname(dirname(exe))}/lib`
  return (await is_directory(dir)) ? dir : null
}

export const lib_dir = async () => {
  const installed = await installed_lib_dir()
  if (installed !== null) return installed
  return is_compiled() ? materialize_natives() : null
}

export const module_names = (text) => {
  const names = new Set()
  for (const line of String(text).split('\n')) {
    const fields = line.trim().split(/\s+/)
    if (fields.length >= 3 && fields[0].startsWith('rt:')) names.add(fields[1])
  }
  return [...names]
}

export const NATIVE_LIBS = Object.freeze([
  { name: 'libdominux.so.1', aliases: ['libdominux.so'] },
  { name: 'libdominux-wl.so.1', aliases: ['libdominux-wl.so'] },
])
export const SHIM_NAME = NATIVE_LIBS[0].name
export const WAYLAND_LIB = NATIVE_LIBS[1].name

const same_bytes = (left, right) => left.length === right.length && left.every((value, index) => value === right[index])
const as_false = () => false
const as_true = () => true
const entry_of = (name) => NATIVE_LIBS.find((library) => library.name === name) ?? { name, aliases: [] }

export const find_native_in = async (dir, name) => {
  if (dir === null || dir === undefined) return null
  for (const candidate of [entry_of(name).name, ...entry_of(name).aliases]) {
    const path = `${dir}/${candidate}`
    if (!((await stat_of(path)) instanceof Error)) return path
  }
  return null
}

export const find_native = async (name) => {
  const installed = await find_native_in(await installed_lib_dir(), name)
  return installed ?? find_native_in(`${SOURCE_SHARE}/native`, name)
}

const native_bytes = async (library) => {
  for (const candidate of [library.name, ...library.aliases]) {
    const bytes = await readFile(`${SOURCE_SHARE}/native/${candidate}`).catch(the_error)
    if (!(bytes instanceof Error)) return bytes
  }
  return null
}

const materialize_native = async (library, dir) => {
  const bytes = await native_bytes(library)
  if (bytes === null) return false
  const target = `${dir}/${library.name}`
  const current = await readFile(target).catch(the_error)
  if (!(current instanceof Error) && same_bytes(current, bytes)) return true
  await mkdir(dir).catch(the_error)
  return writeFile(target, bytes).then(as_true, as_false)
}

const materialize_natives = async () => {
  const exe = await exe_path()
  const dir = `${dirname(dirname(exe))}/lib`
  if (!await materialize_native(NATIVE_LIBS[0], dir)) return null
  for (const library of NATIVE_LIBS.slice(1)) await materialize_native(library, dir)
  return dir
}

export const pid_alive = async (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false
  const result = await run(['kill', '-0', String(pid)])
  return result !== null && !(result instanceof Error) && result.success === true
}

export const read_lock = async (state_dir) => {
  const text = await readFile(`${state_dir}/session.lock`, { encoding: 'utf8' }).catch(the_null)
  if (text === null) return null
  const value = await Promise.resolve()
    .then(() => JSON.parse(text))
    .catch(the_error)
  return value instanceof Error ? null : value
}

const mode_of = (mode) => '0' + (mode & 0o777).toString(8).padStart(3, '0')

export const walk = async (root, prefix = '') => {
  const entries = await list_of(root)
  if (entries instanceof Error) return []
  const files = []
  for (const entry of entries) {
    const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    if (entry.kind === 'dir') {
      files.push(...await walk(entry.path, relative))
      continue
    }
    if (entry.kind !== 'file') continue
    const info = await stat_of(entry.path)
    if (info instanceof Error) continue
    files.push({ path: relative, abs: entry.path, mode: mode_of(info.mode), size: Number(info.size) })
  }
  return files
}

const digest_all = async (files) => {
  const out = []
  for (const file of files) {
    const sha256 = await sha256_file(file.abs).catch(the_error)
    if (sha256 instanceof Error) continue
    out.push({ path: file.path, sha256, mode: file.mode, size: file.size })
  }
  return out
}

export const build_manifest = async (root, options = {}) => {
  const files = await walk(root)
  return {
    name: 'dominux',
    version: options.version ?? 'dev',
    arch: options.arch ?? (await run_trimmed(['uname', '-m'])) ?? 'unknown',
    commit: options.commit ?? '',
    builtAt: options.builtAt ?? new Date().toISOString(),
    sourceDateEpoch: options.sourceDateEpoch ?? Math.floor(Date.now() / 1000),
    files: await digest_all(files),
    tools: options.tools ?? {},
  }
}

export const write_manifest = (root, manifest) =>
  writeFile(manifest_file(root), JSON.stringify(manifest, null, 2) + '\n')

export const read_manifest_at = async (root) => read_manifest_share(share_root(root))

export const read_manifest_share = async (share) => {
  const text = await readFile(`${share}/${MANIFEST_NAME}`, { encoding: 'utf8' }).catch(the_null)
  if (text === null) return null
  const value = await Promise.resolve()
    .then(() => JSON.parse(text))
    .catch(the_error)
  return value instanceof Error ? null : value
}

export const copy_path = async (from, to) => {
  const dir = await is_directory(from)
  if (dir) {
    await mkdir(to)
    const entries = await list_of(from)
    if (entries instanceof Error) return
    for (const entry of entries) await copy_path(entry.path, `${to}/${entry.name}`)
    return
  }
  const bytes = await readFile(from).catch(the_error)
  if (bytes instanceof Error) return
  await writeFile(to, bytes)
  const info = await stat_of(from)
  const mode = info instanceof Error ? 0o644 : info.mode & 0o777
  await chmod(to, mode).catch(the_error)
}

export const symlink_atomic = async (target, link) => {
  const tmp = `${link}.tmp-${Date.now()}`
  await remove(tmp).catch(the_error)
  const result = await run(['ln', '-s', target, tmp])
  if (result === null || result instanceof Error || !result.success) return false
  const moved = await rename(tmp, link).then(() => true, the_error)
  return moved !== false
}

export const instantiate = async (prefix, version) => {
  const ok = await symlink_atomic(`versions/${version}`, current_link(prefix))
  if (!ok) return false
  return symlink_atomic(`${prefix}/current/bin/dominux`, bin_link())
}

export const first_mismatch = async (root, manifest) => {
  const expected = file_digests(manifest)
  for (const [path, sha256] of expected) {
    const actual = await sha256_file(`${root}/${path}`).catch(the_error)
    if (actual instanceof Error) return { path, expected: sha256, actual: null, missing: true }
    if (actual !== String(sha256).toLowerCase()) return { path, expected: sha256, actual, missing: false }
  }
  return null
}

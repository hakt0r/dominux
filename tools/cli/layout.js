import { chmod, env, mkdir, readDir, readFile, remove, rename, stat, writeFile } from 'rt:io'
import { run, run_trimmed } from './exec.js'
import { file_digests, sha256_file } from './manifest.js'
import { DATA_DIR } from './paths.js'
import { as_false, as_true, attempt, the_error, the_null } from '../../src/async.js'
export const DOC_ITEMS = Object.freeze(['LICENSE', 'README.md', 'THIRD_PARTY_NOTICES.md'])
export const TREE_ITEMS = Object.freeze(['src', 'scripts', 'tools', 'systemd', 'docs', 'contrib', ...DOC_ITEMS]),
  SERVER_BINARY = 'dominux-server'
const MANIFEST_NAME = 'manifest.json'
const EMBEDDED_URL = 'file:///__jsrex__'
const HERE = new URL('.', import.meta.url).pathname
const dirname = (path) => path.replace(/\/[^/]*$/, '')
const url_root = () => HERE.replace(/\/tools\/cli\/?$/, '')
const share_from_root = (root) => `${root}/share/dominux`
const same_bytes = (left, right) => left.length === right.length && left.every((value, index) => value === right[index])
const json_of = async (path) => {
  const text = await readFile(path, { encoding: 'utf8' }).catch(the_null)
  if (text === null) return null
  const value = await attempt(() => JSON.parse(text))
  return value instanceof Error ? null : value
}
const exists = async (path) => !((await stat_of(path)) instanceof Error)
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
// A compiled install materialises only docs beside the binary, not the theme or
// wallpaper, so DOMINUX_ROOT must not shadow the embedded assets unless its
// share tree carries them.
export const share_has_assets = async (root) => await is_directory(`${share_from_root(root)}/contrib/theme`)
const resolve_source = async () => {
  const prefix = env('DOMINUX_ROOT')
  if (prefix !== null && prefix !== '' && await share_has_assets(prefix)) {
    return { prefix, share: share_from_root(prefix) }
  }
  if (!is_compiled()) return { prefix: null, share: url_root() }
  const exe = await proc_exe(), root = exe === null ? null : dirname(dirname(exe))
  if (root !== null && await share_has_assets(root)) return { prefix: root, share: share_from_root(root) }
  return { prefix: null, share: url_root() }
}
export const data_dir = (flags = {}) => flags.prefix ?? DATA_DIR
export const flag_set = (flags, name) =>
  flags?.[name] === true || Object.prototype.hasOwnProperty.call(flags ?? {}, name)
export const versions_dir = (prefix) => `${prefix}/versions`
export const version_root = (prefix, version) => `${prefix}/versions/${version}`
export const current_link = (prefix) => `${prefix}/current`
export const share_root = (root) => `${root}/share/dominux`
const manifest_file = (root) => `${share_root(root)}/${MANIFEST_NAME}`
const trim_home = (home) => String(home ?? '').replace(/\/+$/, '')
// A system install updated through sudo must not replace a user's ~/.local/bin/dominux symlink.
export const bin_link_applies = (prefix, home = env('HOME') ?? '') => {
  const root = trim_home(home)
  if (root === '' || root === '/') return false
  const target = trim_home(prefix)
  return target === root || target.startsWith(`${root}/`)
}
const bin_link = (home) => `${trim_home(home)}/.local/bin/dominux`
export const root_of_share = (share = SOURCE_SHARE) => share.replace(/\/share\/dominux\/?$/, '')
const is_directory = async (path) => {
  const info = await stat_of(path)
  return !(info instanceof Error) && info.is_dir === true
}
export const stat_of = (path) => attempt(() => stat(path))
export const list_of = (path) => attempt(() => readDir(path))
let self_pid_cache = null
export const self_pid = async () => {
  if (self_pid_cache !== null) return self_pid_cache
  const text = await readFile('/proc/self/stat', { encoding: 'utf8' }).catch(the_null)
  self_pid_cache = text === null ? 0 : Number(String(text).split(' ')[0]) || 0
  return self_pid_cache
}
const SOURCE = await resolve_source()
export const BUNDLE_ROOT = url_root(), SOURCE_SHARE = SOURCE.share
export const exe_path = async () => {
  const exe = await proc_exe()
  if (exe !== null) return exe
  const cmdline = await readFile('/proc/self/cmdline', { encoding: 'utf8' }).catch(the_null),
    argv0 = cmdline === null ? '' : String(cmdline).split('\0')[0]
  if (argv0.startsWith('/')) return argv0
  if (argv0 !== '') {
    const cwd = await run_trimmed(['pwd'])
    return cwd !== null && cwd !== '' ? `${cwd}/${argv0.replace(/^\.\//, '')}` : argv0
  }
  return env('DOMINUX_JSREX') ?? 'jsrex'
}
export const versioned_prefix = (exe) => {
  const match = /^(.*)\/versions\/[^/]+\/bin\/dominux$/.exec(String(exe ?? ''))
  return match === null ? null : match[1]
}
export const install_prefix_of = async (flags = {}) => {
  if (typeof flags.prefix === 'string' && flags.prefix !== '') return flags.prefix
  const exe = await exe_path()
  return versioned_prefix(exe) ?? data_dir(flags)
}
export const dm_prefix_of = (text) => {
  const match = /^ExecStart=(.*)\/current\/bin\/dominux(?:\s|$)/m.exec(String(text ?? ''))
  return match === null ? null : match[1]
}
export const dm_prefix = async () =>
  dm_prefix_of(await readFile('/etc/systemd/system/dominux-dm.service', { encoding: 'utf8' }).catch(the_null))
export const server_bin = async () => {
  const candidate = `${dirname(await exe_path())}/${SERVER_BINARY}`
  return (await stat_of(candidate)) instanceof Error ? null : candidate
}
export const installed_lib_dir = async () => {
  const dir = `${dirname(dirname(await exe_path()))}/lib`
  return await is_directory(dir) ? dir : null
}
export const materialize_all = async (dir, { share = SOURCE_SHARE, libraries = NATIVE_LIBS } = {}) => {
  let required_ok = true
  for (const library of libraries) {
    const ok = await materialize_native(library, dir, { share })
    if (!ok && library.required !== false) required_ok = false
  }
  return required_ok && await is_directory(dir) ? dir : null
}
export const lib_dir = async () => {
  const installed = await installed_lib_dir()
  if (!is_compiled()) return installed
  return materialize_all(installed ?? `${dirname(dirname(await exe_path()))}/lib`)
}
export const module_names = (text) => [
  ...new Set(
    String(text).split('\n').map((line) => line.trim().split(/\s+/))
      .filter((fields) => fields.length >= 3 && fields[0].startsWith('rt:')).map((fields) => fields[1]),
  ),
]
const legacy_library = (name, aliases, feature, required, symbols) =>
  Object.freeze({
    name,
    aliases: Object.freeze(aliases),
    feature,
    linkage: 'static',
    required,
    symbols: Object.freeze(symbols),
    license: null,
    sha256: null,
  })
export const LEGACY_NATIVE_LIBS = Object.freeze([
  legacy_library('libdominux.so.1', ['libdominux.so'], 'shim', true, ['dx_*']),
  legacy_library('libdominux-wl.so.1', ['libdominux-wl.so'], 'wayland', false, ['dxwl_*']),
])
const alias_fallback = (name) => (name.endsWith('.so.1') ? [name.replace(/\.so\.1$/, '.so')] : [])
const string_list = (
  value,
) => (Array.isArray(value) ? value.filter((entry) => typeof entry === 'string' && entry !== '') : [])
const feature_of = (name) => {
  if (name === 'libdominux.so.1' || name === 'libdominux.so') return 'shim'
  return /^libdominux-([^.]+)\.so/.exec(name)?.[1] ?? 'shim'
}
const normalize_library = (entry) => {
  if (entry === null || typeof entry !== 'object') return null
  const name = typeof entry.name === 'string' ? entry.name.trim() : ''
  if (name === '') return null
  const aliases = string_list(entry.aliases)
  const sha = typeof entry.sha256 === 'string' && /^[0-9a-fA-F]{64}$/.test(entry.sha256)
    ? entry.sha256.toLowerCase()
    : null
  return Object.freeze({
    name,
    aliases: Object.freeze(aliases.length > 0 ? aliases : alias_fallback(name)),
    feature: typeof entry.feature === 'string' && entry.feature !== '' ? entry.feature : feature_of(name),
    linkage: typeof entry.linkage === 'string' ? entry.linkage : 'static',
    required: entry.required !== false,
    symbols: Object.freeze(string_list(entry.symbols)),
    license: typeof entry.license === 'string' ? entry.license : null,
    sha256: sha,
  })
}
export const parse_libs_manifest = async (text) => {
  const value = await attempt(() => JSON.parse(String(text)))
  if (value instanceof Error || value === null || typeof value !== 'object') return null
  if (value.version !== undefined && value.version !== 1) return null
  if (!Array.isArray(value.libraries)) return null
  const libraries = value.libraries.map(normalize_library).filter((entry) => entry !== null)
  return libraries.length === 0 ? null : Object.freeze(libraries)
}
export const load_native_libs = async ({ share = SOURCE_SHARE, paths = null } = {}) => {
  const candidates = Array.isArray(paths)
    ? paths
    : share === null || share === undefined || share === ''
    ? ['native/libs.manifest']
    : [...new Set([`${share}/native/libs.manifest`, 'native/libs.manifest'])]
  for (const path of candidates) {
    const text = await readFile(path, { encoding: 'utf8' }).catch(the_null)
    if (text === null) continue
    const parsed = await parse_libs_manifest(text)
    if (parsed !== null) return parsed
  }
  return LEGACY_NATIVE_LIBS
}
export const NATIVE_LIBS = Object.freeze(await load_native_libs()), native_libraries = () => NATIVE_LIBS
const name_of_feature = (feature, fallback) =>
  NATIVE_LIBS.find((library) => library.feature === feature)?.name ?? fallback
export const SHIM_NAME = name_of_feature('shim', 'libdominux.so.1'),
  WAYLAND_LIB = name_of_feature('wayland', 'libdominux-wl.so.1')
export const POPUP_LIB = name_of_feature('popup', 'libdominux-popup.so.1')
const entry_of = (name) =>
  NATIVE_LIBS.find((library) => library.name === name || library.aliases.includes(name)) ??
    { name, aliases: alias_fallback(name) }
export const native_names = (name) => {
  const entry = entry_of(name)
  return [entry.name, ...(entry.aliases ?? [])].filter((value, index, all) => all.indexOf(value) === index)
}
const native_candidates_in = (
  dir,
  name,
) => (dir === null || dir === undefined ? [] : native_names(name).map((entry) => `${dir}/${entry}`))
export const find_native_in = async (dir, name) => {
  for (const path of native_candidates_in(dir, name)) if (await exists(path)) return path
  return null
}
export const find_native = async (name) =>
  (await find_native_in(await installed_lib_dir(), name)) ?? find_native_in(`${SOURCE_SHARE}/native`, name)
export const native_search_dirs = async () => {
  const dirs = [], installed = await installed_lib_dir()
  if (installed !== null) dirs.push(installed)
  const libs = await lib_dir()
  if (libs !== null && !dirs.includes(libs)) dirs.push(libs)
  return dirs
}
export const native_candidates = async (name, { dirs = null } = {}) =>
  (Array.isArray(dirs) ? dirs : await native_search_dirs()).flatMap((dir) => native_candidates_in(dir, name))
const native_source = async (library, share = SOURCE_SHARE) => {
  for (const candidate of native_names(library.name)) {
    const path = `${share}/native/${candidate}`
    const bytes = await readFile(path).catch(the_error)
    if (!(bytes instanceof Error)) return { path, bytes }
  }
  return null
}
const matches_hash = async (path, expected) => {
  if (expected === null || expected === undefined) return true
  const actual = await sha256_file(path).catch(the_error)
  return !(actual instanceof Error) && actual === String(expected).toLowerCase()
}
export const materialize_native = async (library, dir, { share = SOURCE_SHARE } = {}) => {
  const source = await native_source(library, share)
  if (source === null || !await matches_hash(source.path, library.sha256)) return false
  const target = `${dir}/${library.name}`
  const current = await readFile(target).catch(the_error)
  if (!(current instanceof Error)) {
    if (library.sha256 !== null && library.sha256 !== undefined) {
      if (await matches_hash(target, library.sha256)) return true
    } else if (same_bytes(current, source.bytes)) return true
  }
  await mkdir(dir).catch(the_error)
  return writeFile(target, source.bytes).then(as_true, as_false)
}
export const pid_alive = async (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false
  const result = await run(['kill', '-0', String(pid)])
  return result !== null && !(result instanceof Error) && result.success === true
}
export const read_lock = async (state_dir) => json_of(`${state_dir}/session.lock`)
const mode_of = (mode) => '0' + (mode & 0o777).toString(8).padStart(3, '0')
const walk = async (root, prefix = '') => {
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
    if (!(info instanceof Error)) {
      files.push({ path: relative, abs: entry.path, mode: mode_of(info.mode), size: Number(info.size) })
    }
  }
  return files
}
export const build_manifest = async (root, options = {}) => {
  const digests = []
  for (const file of await walk(root)) {
    const sha256 = await sha256_file(file.abs).catch(the_error)
    if (!(sha256 instanceof Error)) digests.push({ path: file.path, sha256, mode: file.mode, size: file.size })
  }
  return {
    name: 'dominux',
    version: options.version ?? 'dev',
    arch: options.arch ?? (await run_trimmed(['uname', '-m'])) ?? 'unknown',
    commit: options.commit ?? '',
    builtAt: options.builtAt ?? new Date().toISOString(),
    sourceDateEpoch: options.sourceDateEpoch ?? Math.floor(Date.now() / 1000),
    files: digests,
    tools: options.tools ?? {},
  }
}
export const write_manifest = (root, manifest) =>
  writeFile(manifest_file(root), JSON.stringify(manifest, null, 2) + '\n')
export const read_manifest_share = async (share) => json_of(`${share}/${MANIFEST_NAME}`)
export const read_manifest_at = async (root) => read_manifest_share(share_root(root))
export const copy_path = async (from, to) => {
  if (await is_directory(from)) {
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
  await chmod(to, info instanceof Error ? 0o644 : info.mode & 0o777).catch(the_error)
}
export const result_detail = (result) => {
  if (result instanceof Error) return result.message
  const raw = result?.stderr
  const text = typeof raw === 'string' ? raw : raw instanceof Uint8Array ? new TextDecoder().decode(raw) : ''
  const detail = text.trim()
  if (detail !== '') return detail
  return result?.code === null || result?.code === undefined ? '' : `exit ${result.code}`
}
export const symlink_atomic = async (target, link, options = {}) => {
  const runner = options.run ?? run
  const tmp = `${link}.tmp-${Date.now()}`
  await remove(tmp).catch(the_error)
  const linked = await attempt(() => runner(['ln', '-s', target, tmp]))
  if (linked === null || linked instanceof Error || linked.success !== true) {
    await remove(tmp).catch(the_error)
    const detail = result_detail(linked)
    return new Error(`could not create link ${link} -> ${target}: ${detail === '' ? 'ln failed' : detail}`)
  }
  const renamed = await rename(tmp, link).then(the_null, the_error)
  if (renamed !== null) {
    await remove(tmp).catch(the_error)
    return new Error(`could not update link ${link}: ${renamed.message}`)
  }
  return null
}
const link_target = async (link) => {
  const target = await run_trimmed(['readlink', link])
  return target === null || target === '' ? null : target
}
const restore_link = async (link, previous, options) => {
  if (previous === null) {
    await remove(link).catch(the_error)
    return
  }
  await symlink_atomic(previous, link, options)
}
export const instantiate = async (prefix, version, options = {}) => {
  const link = current_link(prefix)
  const previous = await link_target(link)
  const current = await symlink_atomic(`versions/${version}`, link, options)
  if (current instanceof Error) return current
  const home = options.home ?? env('HOME') ?? ''
  if (!bin_link_applies(prefix, home)) return null
  await mkdir(dirname(bin_link(home))).catch(the_error)
  const bin = await symlink_atomic(`${prefix}/current/bin/dominux`, bin_link(home), options)
  if (!(bin instanceof Error)) return null
  await restore_link(link, previous, options)
  return bin
}
export const first_mismatch = async (root, manifest) => {
  for (const [path, sha256] of file_digests(manifest)) {
    const actual = await sha256_file(`${root}/${path}`).catch(the_error)
    if (actual instanceof Error) return { path, expected: sha256, actual: null, missing: true }
    if (actual !== String(sha256).toLowerCase()) return { path, expected: sha256, actual, missing: false }
  }
  return null
}
export const native_lib_mismatch = async (root) => {
  const dir = `${root}/lib`
  for (const library of NATIVE_LIBS) {
    const path = await find_native_in(dir, library.name)
    if (path === null) {
      if (library.required !== false) {
        return { path: `lib/${library.name}`, expected: library.sha256 ?? null, actual: null, missing: true }
      }
      continue
    }
    if (library.sha256 === null || library.sha256 === undefined) continue
    const actual = await sha256_file(path).catch(the_error)
    const relative = path.startsWith(`${root}/`) ? path.slice(root.length + 1) : `lib/${library.name}`
    if (actual instanceof Error) return { path: relative, expected: library.sha256, actual: null, missing: true }
    if (actual !== library.sha256.toLowerCase()) {
      return { path: relative, expected: library.sha256, actual, missing: false }
    }
  }
  return null
}

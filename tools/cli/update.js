import { chmod, env, mkdir, readDir, readFile, remove, rename, stat, writeFile } from 'rt:io'
import { CACHE_DIR, is_tty, STATE_DIR, terminal_size, VERSION } from './paths.js'
import { create_progress } from '../tui/progress.js'
import { MANUAL_UPDATE_HINT, read_latest, sha256_file } from './manifest.js'
import { has, run as spawn, run_inherit, run_trimmed, succeeded } from './exec.js'
import {
  copy_path,
  current_link,
  data_dir,
  dm_prefix,
  first_mismatch,
  flag_set,
  install_prefix_of,
  instantiate,
  native_lib_mismatch,
  pid_alive,
  read_lock,
  read_manifest_at,
  result_detail,
  root_of_share,
  self_pid,
  SOURCE_SHARE,
  version_root,
  versions_dir,
} from './layout.js'
import { current_uid, paths_writable, quote } from './system-root.js'
import { attempt, noop, the_error, the_null } from '../../src/async.js'
const STALL_MS = 20000,
  FETCH_TIMEOUT_MS = 900000
export { MANUAL_UPDATE_HINT, sha256_file }
const with_update_hint = (message) => {
  const text = String(message ?? '')
  return /op_web_digest/i.test(text) && !text.includes(MANUAL_UPDATE_HINT) ? `${text}; ${MANUAL_UPDATE_HINT}` : text
}
const parts = (version) => String(version ?? '').split(/[^0-9]+/).filter(Boolean).map(Number)
const newer = (candidate, current) => {
  const a = parts(candidate), b = parts(current)
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const left = a[index] ?? 0, right = b[index] ?? 0
    if (left !== right) return left > right
  }
  return false
}
export const version_url = (url, from, to) => {
  if (typeof url !== 'string' || url === '') return url
  const source = String(from ?? ''), target = String(to ?? '')
  if (source === '' || source === target) return url
  const pattern = source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return url.replace(new RegExp(pattern, 'g'), target)
}
export const sums_url = (url) => {
  const text = String(url ?? '')
  if (!text.includes('/releases/download/')) return null
  const slash = text.lastIndexOf('/')
  return slash < 0 ? null : `${text.slice(0, slash)}/SHA256SUMS`
}
export const check = async () => {
  const latest = await read_latest()
  return {
    current: VERSION,
    latest: latest.version ?? null,
    available: VERSION !== 'dev' && newer(latest.version, VERSION),
    sha256: latest.sha256 ?? null,
    url: latest.url ?? null,
    notes: latest.notes ?? null,
  }
}
const requested_version = (argv, flags) => {
  if (typeof flags.version === 'string') return flags.version
  return flags.version === true ? argv.find((arg) => /^\d+\.\d+/.test(String(arg))) ?? null : null
}
const report_check = (result, json) => {
  if (json) {
    console.log(JSON.stringify(result, null, 2))
    return 0
  }
  console.log(`current:   ${result.current}`)
  console.log(`latest:    ${result.latest ?? 'unavailable'}`)
  console.log(`available: ${result.available ? 'yes' : 'no'}`)
  if (result.notes) console.log(`notes:     ${result.notes}`)
  if (result.url) console.log(`url:       ${result.url}`)
  return 0
}
const concat = (chunks, total) => {
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}
const read_with_stall = async (reader) => {
  const { promise, resolve } = Promise.withResolvers()
  const timer = setTimeout(() => resolve(null), STALL_MS)
  try {
    return await Promise.race([reader.read(), promise])
  } finally {
    clearTimeout(timer)
  }
}
const stream_body = async (response, expected, progress) => {
  const total = expected > 0 ? expected : Number(response.headers.get('content-length')) || 0
  if (total > 0) progress?.set_total(total)
  if (response.body === null || response.body === undefined) {
    const bytes = new Uint8Array(await response.arrayBuffer())
    progress?.update(bytes.length)
    return bytes
  }
  const reader = response.body.getReader(), chunks = []
  let received = 0
  for (;;) {
    const result = await read_with_stall(reader)
    if (result === null) {
      if (total > 0 && received >= total) break
      await reader.cancel().catch(noop)
      throw new Error(`download stalled at ${received} bytes`)
    }
    if (result.done) break
    chunks.push(result.value)
    received += result.value.length
    progress?.update(received)
  }
  return concat(chunks, received)
}
const download = async (url, { expected = 0, progress } = {}) => {
  const attempt = async () => {
    const response = await fetch(url, { timeoutMs: FETCH_TIMEOUT_MS })
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`)
    return stream_body(response, expected, progress)
  }
  const first = await attempt().catch(the_error)
  if (!(first instanceof Error)) return first
  progress?.retry(first.message)
  return attempt()
}
const signature_key = (latest) => {
  const signature = latest.minisign ?? latest.sig
  if (signature == null) return { signature: null, key: null }
  return {
    signature,
    key: env('DOMINUX_MINISIGN_PUBKEY') ??
      (typeof signature === 'object' ? signature.publicKey ?? signature.key ?? null : null),
  }
}
const verify_signature = async (latest, tarball) => {
  const required = env('DOMINUX_REQUIRE_SIGNATURE') === '1'
  const { signature, key } = signature_key(latest)
  if (!required && signature == null) return true
  if (signature == null || key == null) {
    if (required) throw new Error('signature required but latest.json carries no usable key')
    return true
  }
  if (!await has('minisign')) {
    if (required) throw new Error('signature required but minisign is not installed')
    console.warn('dominux: minisign not installed; skipping the optional signature check')
    return true
  }
  const result = await spawn(['minisign', '-Vm', tarball, '-P', key])
  if (result === null || result instanceof Error || !result.success) {
    throw new Error('minisign rejected the release signature')
  }
  return true
}
const verify_sums = async (stage) => {
  const text = await readFile(`${stage}/SHA256SUMS`, { encoding: 'utf8' }).catch(the_null)
  if (text === null) return null
  for (const line of text.split('\n')) {
    const match = /^([0-9a-f]{64})\s+\*?(.+)$/.exec(line.trim())
    if (match === null) continue
    const actual = await sha256_file(`${stage}/${match[2]}`)
    if (actual instanceof Error) {
      if (actual.manual_update === true) throw actual
      return { path: match[2], expected: match[1], actual: null }
    }
    if (actual !== match[1]) return { path: match[2], expected: match[1], actual }
  }
  return false
}
const stat_kind = async (path, kind) => {
  const info = await attempt(() => stat(path))
  return !(info instanceof Error) && info[kind] === true
}
const stage_root = async (stage, version) => {
  if (await stat_kind(`${stage}/bin/dominux`, 'is_file')) return stage
  if (await stat_kind(`${stage}/versions/${version}`, 'is_dir')) return `${stage}/versions/${version}`
  if (await stat_kind(`${stage}/share/dominux/manifest.json`, 'is_file')) return stage
  const entries = await attempt(() => readDir(stage))
  if (entries instanceof Error) return null
  for (const entry of entries) {
    if (entry.kind === 'dir' && await stat_kind(`${entry.path}/share/dominux/manifest.json`, 'is_file')) {
      return entry.path
    }
  }
  return null
}
const verify_stage = async (stage, version) => {
  const root = await stage_root(stage, version)
  if (root === null) return { path: `versions/${version}`, missing: true }
  const sums = (await verify_sums(root)) ?? (await verify_sums(stage))
  if (sums !== null && sums !== false) return sums
  if (sums === false) return null
  const manifest = await read_manifest_at(root)
  return manifest === null
    ? { path: 'share/dominux/manifest.json', missing: true }
    : (await first_mismatch(root, manifest)) ?? await native_lib_mismatch(root)
}
export const move = async (from, to) => {
  const renamed = await rename(from, to).then(the_null, the_error)
  if (renamed === null) return null
  const result = await spawn(['mv', from, to])
  if (succeeded(result)) return null
  const detail = result_detail(result)
  return new Error(`could not move ${from} to ${to}: ${detail === '' ? renamed.message : detail}`)
}
const is_archive = (name) => /\.(tar\.gz|tgz|tar)$/.test(String(name ?? '')),
  is_packed = (name) => /\.gz$/.test(String(name ?? ''))
const artifact_name = (url) => String(url ?? '').split('/').pop().split('?')[0]
const sums_digest = async (url, name) => {
  if (url === null || name === '') return null
  const response = await fetch(url, { timeoutMs: 30000 }).catch(the_error)
  if (response instanceof Error || !response.ok) return null
  const text = await response.text().catch(the_error)
  if (text instanceof Error) return null
  for (const line of String(text).split('\n')) {
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line.trim())
    if (match !== null && match[2] === name) return match[1].toLowerCase()
  }
  return null
}
const run_ok = async (argv, message) => {
  const result = await spawn(argv)
  if (result === null || result instanceof Error || !result.success) throw new Error(message)
}
const stage_archive = (stage, archive) => run_ok(['tar', '-xzf', archive, '-C', stage], `could not extract ${archive}`)
const stage_binary = async (stage, archive) => {
  await mkdir(`${stage}/bin`)
  await copy_path(archive, `${stage}/bin/dominux`)
  await chmod(`${stage}/bin/dominux`, 0o755).catch(the_error)
}
const quoted = (path) => `'${String(path).replace(/'/g, `'\\''`)}'`
const on_download_error = (progress) => (error) => {
  progress.abort()
  return error
}
const stage_packed = async (stage, archive) => {
  await mkdir(`${stage}/bin`)
  const target = `${stage}/bin/dominux`
  await run_ok(['sh', '-c', `gzip -dc ${quoted(archive)} > ${quoted(target)}`], `could not decompress ${archive}`)
  await chmod(target, 0o755).catch(the_error)
}
const archive_existing = async (target) => {
  const existing = await stat(target).catch(the_error)
  if (existing instanceof Error) return { error: null, moved: false }
  await remove(`${target}.old`, { recursive: true }).catch(the_error)
  const moved = await rename(target, `${target}.old`).then(the_null, the_error)
  if (moved !== null) return { error: new Error(`could not set aside ${target}: ${moved.message}`), moved: false }
  return { error: null, moved: true }
}
const restore_archived = async (target, moved) => {
  await remove(target, { recursive: true }).catch(the_error)
  if (moved) await rename(`${target}.old`, target).catch(the_error)
}
const install_version = async (stage, version, flags) => {
  const prefix = data_dir(flags)
  const target = version_root(prefix, version)
  const lock = await read_lock(STATE_DIR)
  if (lock !== null && lock.version === version && await pid_alive(lock.pid)) {
    throw new Error(`version ${version} is running; stop the session before updating`)
  }
  const archive = await archive_existing(target)
  if (archive.error !== null) throw archive.error
  const made = await mkdir(versions_dir(prefix)).catch(the_error)
  if (made instanceof Error) {
    await restore_archived(target, archive.moved)
    throw new Error(`could not create ${versions_dir(prefix)}: ${made.message}`)
  }
  const root = await stage_root(stage, version)
  if (root === null) {
    await restore_archived(target, archive.moved)
    throw new Error(`the artifact has no versions/${version} tree`)
  }
  const moved = await move(root, target)
  if (moved instanceof Error) {
    await restore_archived(target, archive.moved)
    throw new Error(`could not move the release into ${target}: ${moved.message}`)
  }
  if ((await stat(target).catch(the_error)) instanceof Error) {
    await restore_archived(target, archive.moved)
    throw new Error(`the release was not installed at ${target}`)
  }
  const links = await instantiate(prefix, version)
  if (links instanceof Error) {
    await restore_archived(target, archive.moved)
    throw links
  }
  await remove(`${target}.old`, { recursive: true }).catch(the_error)
  return target
}
const FORWARD_FLAGS = Object.freeze({
  prefix: '--prefix',
  version: '--version',
  check: '--check',
  json: '--json',
  force: '--force',
  manager: '--manager',
  bootsplash: '--bootsplash',
  now: '--now',
  dryRun: '--dry-run',
  system: '--system',
  noService: '--no-service',
  root: '--root',
})
const flag_argv = (argv, flags) => {
  const out = []
  for (const [key, value] of Object.entries(flags)) {
    const flag = FORWARD_FLAGS[key]
    if (flag === undefined) continue
    if (key === 'version' && value === true) {
      const version = requested_version(argv, flags)
      if (version !== null) out.push(flag, String(version))
      continue
    }
    if (value === true) out.push(flag)
    else if (typeof value === 'string' && value !== '') out.push(flag, value)
  }
  return out
}
export const sudo_update_argv = (prefix, argv, flags = {}) => [
  'sudo',
  `${prefix}/current/bin/dominux`,
  'update',
  ...flag_argv(argv, flags),
]
export const needs_elevation = async (flags = {}, prefix = data_dir(flags)) => {
  if (flags.dryRun === true || flag_set(flags, 'check')) return false
  const uid = await current_uid(flags)
  if (uid === 0) return false
  return !await paths_writable(flags, [prefix, versions_dir(prefix)], uid)
}
const elevation_runner = (flags) => flags.run ?? flags.run_inherit ?? run_inherit
export const elevate_update = async (argv, flags = {}) => {
  const prefix = await install_prefix_of(flags)
  if (!await needs_elevation(flags, prefix)) return null
  const command = sudo_update_argv(prefix, argv, flags)
  const result = await attempt(() => elevation_runner(flags)(command))
  if (succeeded(result)) return result.code ?? 0
  const hint = command.map(quote).join(' ')
  const detail = result_detail(result)
  return new Error(
    `could not update ${prefix} without root${detail === '' ? '' : `: ${detail}`}; rerun: ${hint}`,
  )
}
const report_failure = (error, flags) => {
  const message = with_update_hint(error.message)
  if (flags.json) console.log(JSON.stringify({ error: message }))
  else console.error(`dominux: update failed: ${message}`)
  return 1
}

const refresh_flags = (flags) => {
  const extras = []
  if (flag_set(flags, 'manager')) extras.push('--manager')
  if (flag_set(flags, 'bootsplash')) extras.push('--bootsplash')
  if (flag_set(flags, 'force') && flag_set(flags, 'bootsplash')) extras.push('--force')
  if (flag_set(flags, 'now') && flag_set(flags, 'manager')) extras.push('--now')
  return extras
}
const display_manager_note = async (prefix, version, flags, updated) => {
  if (flags.json === true) return
  const dm = await dm_prefix()
  if (dm === null) return
  if (dm !== prefix) {
    console.warn(`dominux: note: the display manager uses ${dm}/current, not ${prefix}`)
    console.warn(`dominux: update the desktop install with: sudo ${dm}/current/bin/dominux update`)
    return
  }
  if (updated) {
    console.log(`dominux: display manager uses this install; restart dominux-dm.service or log out for ${version}`)
  }
}
const perform = async (argv, flags) => {
  const prefix = await install_prefix_of(flags)
  const scoped = { ...flags, prefix }
  const latest = await read_latest()
  const requested = requested_version(argv, flags)
  const version = requested ?? latest.version
  if (version == null) throw new Error('latest.json has no version')
  const same = version === latest.version
  const url = same ? latest.url : version_url(latest.url, latest.version, version)
  const expected = same ? latest.sha256 : await sums_digest(sums_url(url), artifact_name(url))
  const installed = await stat(`${version_root(prefix, version)}/bin/dominux`).catch(the_error)
  if (requested === null && version === VERSION && !(installed instanceof Error)) {
    console.log(`dominux ${version} is up to date`)
    await display_manager_note(prefix, version, scoped, false)
    return 0
  }
  if (flags.dryRun) {
    console.log(`would: update ${VERSION} -> ${version}`)
    console.log(`would: download ${url}`)
    if (expected) console.log(`would: verify sha256 ${expected}`)
    console.log('would: verify the artifact against latest.json')
    console.log(`would: point ${current_link(prefix)} at versions/${version}`)
    const extras = refresh_flags(flags)
    if (extras.length > 0) console.log(`would: refresh the install with ${extras.join(' ')}`)
    return 0
  }
  if (expected == null) console.warn('dominux: no sha256 for this release; relying on the artifact signature')
  const size = await terminal_size()
  const progress = create_progress({
    label: `dominux ${VERSION} -> ${version}`,
    total: Number(latest.size) || 0,
    tty: await is_tty(),
    width: size?.columns ?? 80,
  })
  const bytes = await download(url, { expected: Number(latest.size) || 0, progress }).catch(
    on_download_error(progress),
  )
  if (bytes instanceof Error) throw bytes
  progress.done(bytes.length)
  const name = artifact_name(url)
  await mkdir(CACHE_DIR)
  const archive = `${CACHE_DIR}/${name}`
  await writeFile(archive, bytes)
  const actual = await sha256_file(archive)
  if (actual instanceof Error) {
    await remove(archive).catch(the_error)
    throw actual
  }
  if (expected !== null && expected.toLowerCase() !== actual) {
    await remove(archive).catch(the_error)
    throw new Error(`sha256 mismatch: expected ${expected}, got ${actual}`)
  }
  await verify_signature(latest, archive)
  const stage = `${CACHE_DIR}/stage-${await self_pid()}`
  await remove(stage, { recursive: true }).catch(the_error)
  await mkdir(stage)
  if (is_archive(name)) {
    await stage_archive(stage, archive)
    const mismatch = await verify_stage(stage, version)
    if (mismatch !== null && mismatch !== undefined) throw new Error(`release verification failed: ${mismatch.path}`)
  } else if (is_packed(name)) await stage_packed(stage, archive)
  else await stage_binary(stage, archive)
  const target = await install_version(stage, version, scoped)
  await remove(stage, { recursive: true }).catch(the_error)
  const refresh = await spawn([
    `${target}/bin/dominux`,
    'install',
    '--no-service',
    '--prefix',
    prefix,
    ...refresh_flags(scoped),
  ])
  if (refresh === null || refresh instanceof Error || !refresh.success) {
    throw new Error('the new binary could not finish its install')
  }
  if (flags.json) console.log(JSON.stringify({ ok: true, from: VERSION, to: version, installed: target, url }, null, 2))
  else console.log(`dominux: updated ${VERSION} -> ${version} (${target})`)
  await display_manager_note(prefix, version, scoped, true)
  return 0
}

const resolve_root = async (flags) => {
  if (typeof flags.root === 'string') return flags.root
  if (typeof flags.prefix === 'string') return run_trimmed(['readlink', '-f', `${flags.prefix}/current`])
  return root_of_share(SOURCE_SHARE)
}
export const verify = async (argv, flags = {}) => {
  const root = await resolve_root(flags)
  if (root === null || root === '') {
    console.error('dominux: cannot resolve the installed tree; pass --prefix or --root')
    return 1
  }
  const manifestText = await readFile(`${root}/share/dominux/manifest.json`, { encoding: 'utf8' }).catch(the_null)
  if (manifestText === null) {
    console.error(`dominux: no manifest at ${root}/share/dominux/manifest.json`)
    return 1
  }
  const manifest = await attempt(() => JSON.parse(manifestText))
  if (manifest instanceof Error) {
    console.error(`dominux: manifest is not valid JSON: ${manifest.message}`)
    return 1
  }
  const mismatch = await attempt(async () => (await first_mismatch(root, manifest)) ?? await native_lib_mismatch(root))
  if (mismatch instanceof Error) {
    console.error(`dominux: verify failed: ${with_update_hint(mismatch.message)}`)
    return 1
  }
  if (flags.json) {
    console.log(JSON.stringify({ root, checked: (manifest.files ?? []).length, mismatch }, null, 2))
    return mismatch === null ? 0 : 1
  }
  if (mismatch === null) {
    console.log(`dominux: ${manifest.files?.length ?? 0} files match ${root}`)
    return 0
  }
  console.error(
    mismatch.missing
      ? `dominux: missing ${mismatch.path}`
      : `dominux: ${mismatch.path}: expected ${mismatch.expected}, got ${mismatch.actual}`,
  )
  return 1
}
export const run = async (argv, flags = {}) => {
  if (flag_set(flags, 'check')) {
    const result = await check().catch(the_error)
    if (result instanceof Error) {
      if (flags.json) console.log(JSON.stringify({ error: result.message }))
      else console.error(`dominux: update check failed: ${result.message}`)
      return 1
    }
    return report_check(result, flags.json === true)
  }
  const elevated = await elevate_update(argv, flags).catch(the_error)
  if (elevated instanceof Error) return report_failure(elevated, flags)
  if (elevated !== null) return elevated
  const code = await perform(argv, flags).catch(the_error)
  if (code instanceof Error) return report_failure(code, flags)
  return code
}

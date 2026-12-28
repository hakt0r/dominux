// update — fetch latest.json, verify the tarball, swap `current` atomically.

import { mkdir, chmod, readFile, writeFile, remove, rename, env, stat, readDir } from 'rt:io'
import { VERSION, CACHE_DIR, STATE_DIR, is_tty, terminal_size } from './paths.js'
import { create_progress } from '../tui/progress.js'
import { MANUAL_UPDATE_HINT, read_latest, sha256_file } from './manifest.js'
import { run as spawn, run_trimmed, has } from './exec.js'
import {
  current_link,
  copy_path,
  data_dir,
  find_native_in,
  flag_set,
  instantiate,
  NATIVE_LIBS,
  pid_alive,
  read_lock,
  read_manifest_at,
  root_of_share,
  self_pid,
  SOURCE_SHARE,
  version_root,
  versions_dir,
} from './layout.js'

const the_error = (error) => error
const the_null = () => null

export { MANUAL_UPDATE_HINT, sha256_file }

const with_update_hint = (message) => {
  const text = String(message ?? '')
  return /op_web_digest/i.test(text) && !text.includes(MANUAL_UPDATE_HINT) ? `${text}; ${MANUAL_UPDATE_HINT}` : text
}

const mismatch_or_error = async (path, expected, actual_of) => {
  const actual = await actual_of()
  if (actual instanceof Error) {
    if (actual.manual_update === true) throw actual
    return { path, expected, actual: null, missing: true }
  }
  return actual === String(expected).toLowerCase() ? null : { path, expected, actual, missing: false }
}

const first_mismatch = async (root, manifest) => {
  for (const file of manifest?.files ?? []) {
    const mismatch = await mismatch_or_error(file.path, file.sha256, () => sha256_file(`${root}/${file.path}`))
    if (mismatch !== null) return mismatch
  }
  return null
}

const native_lib_mismatch = async (root) => {
  for (const library of NATIVE_LIBS) {
    const path = await find_native_in(`${root}/lib`, library.name)
    if (path === null) {
      if (library.required !== false) return { path: `lib/${library.name}`, expected: library.sha256 ?? null, actual: null, missing: true }
      continue
    }
    if (library.sha256 === null || library.sha256 === undefined) continue
    const relative = path.startsWith(`${root}/`) ? path.slice(root.length + 1) : `lib/${library.name}`
    const mismatch = await mismatch_or_error(relative, library.sha256, () => sha256_file(path))
    if (mismatch !== null) return mismatch
  }
  return null
}

const parts = (version) => String(version ?? '').split(/[^0-9]+/).filter(Boolean).map(Number)

export const newer = (candidate, current) => {
  const a = parts(candidate)
  const b = parts(current)
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const left = a[index] ?? 0
    const right = b[index] ?? 0
    if (left !== right) return left > right
  }
  return false
}

export const check = async () => {
  const latest = await read_latest()
  const current = VERSION
  return {
    current,
    latest: latest.version ?? null,
    available: current !== 'dev' && newer(latest.version, current),
    sha256: latest.sha256 ?? null,
    url: latest.url ?? null,
    notes: latest.notes ?? null,
  }
}

const requested_version = (argv, flags) => {
  if (typeof flags.version === 'string') return flags.version
  if (flags.version !== true) return null
  return argv.find((arg) => /^\d+\.\d+/.test(String(arg))) ?? null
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

const STALL_MS = 20000
const FETCH_TIMEOUT_MS = 900000
const the_noop = () => {}

const concat = (chunks, total) => {
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

const read_with_stall = (reader) => {
  let timer
  const stalled = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), STALL_MS)
  })
  return Promise.race([reader.read(), stalled]).then(
    (result) => {
      clearTimeout(timer)
      return result
    },
    (error) => {
      clearTimeout(timer)
      throw error
    },
  )
}

const stream_body = async (response, expected, progress) => {
  const declared = Number(response.headers.get('content-length')) || 0
  const total = expected > 0 ? expected : declared
  if (total > 0) progress?.set_total(total)
  if (response.body === null || response.body === undefined) {
    const bytes = new Uint8Array(await response.arrayBuffer())
    progress?.update(bytes.length)
    return bytes
  }
  const reader = response.body.getReader()
  const chunks = []
  let received = 0
  for (;;) {
    const result = await read_with_stall(reader)
    if (result === null) {
      if (total > 0 && received >= total) break
      await reader.cancel().catch(the_noop)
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
  const key = env('DOMINUX_MINISIGN_PUBKEY')
    ?? (typeof signature === 'object' ? signature.publicKey ?? signature.key ?? null : null)
  return { signature, key }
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

const is_dir = async (path) => {
  const info = await Promise.resolve().then(() => stat(path)).catch(the_error)
  return !(info instanceof Error) && info.is_dir === true
}

const is_file = async (path) => {
  const info = await Promise.resolve().then(() => stat(path)).catch(the_error)
  return !(info instanceof Error) && info.is_file === true
}

const stage_root = async (stage, version) => {
  if (await is_file(`${stage}/bin/dominux`)) return stage
  const direct = `${stage}/versions/${version}`
  if (await is_dir(direct)) return direct
  if (await is_file(`${stage}/share/dominux/manifest.json`)) return stage
  const entries = await Promise.resolve().then(() => readDir(stage)).catch(the_error)
  if (entries instanceof Error) return null
  for (const entry of entries) {
    if (entry.kind !== 'dir') continue
    if (await is_file(`${entry.path}/share/dominux/manifest.json`)) return entry.path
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
  if (manifest === null) return { path: 'share/dominux/manifest.json', missing: true }
  return (await first_mismatch(root, manifest)) ?? await native_lib_mismatch(root)
}

const move = async (from, to) => {
  const moved = await rename(from, to).then(() => true, the_error)
  if (moved !== false) return true
  const result = await spawn(['mv', from, to])
  return result !== null && !(result instanceof Error) && result.success === true
}

const is_archive = (name) => /\.(tar\.gz|tgz|tar)$/.test(String(name ?? ''))

const is_packed = (name) => /\.gz$/.test(String(name ?? ''))

const artifact_name = (url) => String(url ?? '').split('/').pop().split('?')[0]

const stage_archive = async (stage, archive) => {
  const extracted = await spawn(['tar', '-xzf', archive, '-C', stage])
  if (extracted === null || extracted instanceof Error || !extracted.success) {
    throw new Error(`could not extract ${archive}`)
  }
}

const stage_binary = async (stage, archive) => {
  await mkdir(`${stage}/bin`)
  await copy_path(archive, `${stage}/bin/dominux`)
  await chmod(`${stage}/bin/dominux`, 0o755).catch(the_error)
}

const quoted = (path) => `'${String(path).replace(/'/g, `'\\''`)}'`

const stage_packed = async (stage, archive) => {
  await mkdir(`${stage}/bin`)
  const target = `${stage}/bin/dominux`
  const unpacked = await spawn(['sh', '-c', `gzip -dc ${quoted(archive)} > ${quoted(target)}`])
  if (unpacked === null || unpacked instanceof Error || !unpacked.success) {
    throw new Error(`could not decompress ${archive}`)
  }
  await chmod(target, 0o755).catch(the_error)
}

const install_version = async (stage, version, flags) => {
  const prefix = data_dir(flags)
  const target = version_root(prefix, version)
  const lock = await read_lock(STATE_DIR)
  if (lock !== null && lock.version === version && await pid_alive(lock.pid)) {
    throw new Error(`version ${version} is running; stop the session before updating`)
  }
  const existing = await spawn(['test', '-e', target])
  if (existing !== null && !(existing instanceof Error) && existing.success) {
    await remove(`${target}.old`, { recursive: true }).catch(the_error)
    await rename(target, `${target}.old`)
  }
  await mkdir(versions_dir(prefix))
  await mkdir(`${env('HOME') ?? '/'}/.local/bin`).catch(the_error)
  const root = await stage_root(stage, version)
  if (root === null) throw new Error(`the artifact has no versions/${version} tree`)
  if (!await move(root, target)) {
    await rename(`${target}.old`, target).catch(the_error)
    throw new Error(`could not move the release into ${target}`)
  }
  await remove(`${target}.old`, { recursive: true }).catch(the_error)
  if (!await instantiate(prefix, version)) throw new Error('could not update the current/bin links')
  return target
}

const perform = async (argv, flags) => {
  const latest = await read_latest()
  const requested = requested_version(argv, flags)
  const version = requested ?? latest.version
  if (version == null) throw new Error('latest.json has no version')
  const same = version === latest.version
  const url = same ? latest.url : String(latest.url ?? '').replace(latest.version, version)
  const expected = same ? latest.sha256 : null
  const installed = await stat(`${version_root(data_dir(flags), version)}/bin/dominux`).catch(the_error)
  const current = !(installed instanceof Error)
  if (requested === null && version === VERSION && current) {
    console.log(`dominux ${version} is up to date`)
    return 0
  }

  if (flags.dryRun) {
    console.log(`would: update ${VERSION} -> ${version}`)
    console.log(`would: download ${url}`)
    if (expected) console.log(`would: verify sha256 ${expected}`)
    console.log(`would: verify the artifact against latest.json`)
    console.log(`would: point ${current_link(data_dir(flags))} at versions/${version}`)
    return 0
  }

  if (expected == null) console.warn('dominux: latest.json carries no sha256; relying on the artifact signature')
  const tty = await is_tty()
  const size = await terminal_size()
  const progress = create_progress({
    label: `dominux ${VERSION} -> ${version}`,
    total: Number(latest.size) || 0,
    tty,
    width: size?.columns ?? 80,
  })
  const bytes = await download(url, { expected: Number(latest.size) || 0, progress }).catch((error) => {
    progress.abort()
    return error
  })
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
    if (mismatch !== null && mismatch !== undefined) {
      throw new Error(`release verification failed: ${mismatch.path}`)
    }
  } else {
    if (is_packed(name)) await stage_packed(stage, archive)
    else await stage_binary(stage, archive)
  }
  const target = await install_version(stage, version, flags)
  await remove(stage, { recursive: true }).catch(the_error)
  const refresh = await spawn([`${target}/bin/dominux`, 'install', '--no-service', '--prefix', data_dir(flags)])
  if (refresh === null || refresh instanceof Error || !refresh.success) {
    throw new Error('the new binary could not finish its install')
  }
  if (flags.json) {
    console.log(JSON.stringify({ ok: true, from: VERSION, to: version, installed: target, url }, null, 2))
  } else {
    console.log(`dominux: updated ${VERSION} -> ${version} (${target})`)
  }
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
  const manifest = await Promise.resolve().then(() => JSON.parse(manifestText)).catch(the_error)
  if (manifest instanceof Error) {
    console.error(`dominux: manifest is not valid JSON: ${manifest.message}`)
    return 1
  }
  const mismatch = await Promise.resolve()
    .then(async () => (await first_mismatch(root, manifest)) ?? await native_lib_mismatch(root))
    .catch(the_error)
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
  if (mismatch.missing) console.error(`dominux: missing ${mismatch.path}`)
  else console.error(`dominux: ${mismatch.path}: expected ${mismatch.expected}, got ${mismatch.actual}`)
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
  const code = await perform(argv, flags).catch(the_error)
  if (code instanceof Error) {
    const message = with_update_hint(code.message)
    if (flags.json) console.log(JSON.stringify({ error: message }))
    else console.error(`dominux: update failed: ${message}`)
    return 1
  }
  return code
}

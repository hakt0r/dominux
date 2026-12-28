// install — place this tree under versions/<version> and point current at it.

import { mkdir, chmod, readFile, remove, rename, writeFile, env } from 'rt:io'
import { VERSION, STATE_DIR } from './paths.js'
import { run_trimmed } from './exec.js'
import { PAM_PATH, read_pam_service } from './pam.js'
import { stage_text } from './stage.js'
import { sha256_file } from './manifest.js'
import {
  BUNDLE_ROOT,
  DOC_ITEMS,
  NATIVE_LIBS,
  SHIM_NAME,
  TREE_ITEMS,
  SOURCE_SHARE,
  build_manifest,
  copy_path,
  data_dir,
  exe_path,
  flag_set,
  instantiate,
  is_compiled,
  pid_alive,
  read_lock,
  read_manifest_share,
  self_pid,
  share_root,
  stat_of,
  version_root,
  versions_dir,
  write_manifest,
  module_names,
} from './layout.js'

const the_error = (error) => error

const WRAPPER = `#!/bin/sh
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
export DOMINUX_ROOT="$ROOT"
export LD_LIBRARY_PATH="$ROOT/lib\${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
exec "$ROOT/bin/jsrex" run "$ROOT/share/dominux/tools/dominux.js" "$@"
`

const exists = async (path) => !((await stat_of(path)) instanceof Error)

const say = (flags, text) => console.log(flags.dryRun ? `would: ${text}` : text)

const running_version = async (version) => {
  const lock = await read_lock(STATE_DIR)
  if (lock === null || lock.version !== version) return false
  return pid_alive(lock.pid)
}

const copy_tree = async (staging, flags) => {
  const target = share_root(staging)
  if (!flags.dryRun) await mkdir(target)
  for (const item of TREE_ITEMS) {
    const from = `${SOURCE_SHARE}/${item}`
    if (!await exists(from)) continue
    say(flags, `copy ${item}`)
    if (!flags.dryRun) await copy_path(from, `${target}/${item}`)
  }
}

const copy_binary = async (staging, flags) => {
  const exe = await exe_path()
  const from = await stat_of(exe)
  if (from instanceof Error) {
    console.warn(`dominux: runtime binary not found at ${exe}; the install cannot start`)
    return
  }
  if (is_compiled()) return copy_compiled(staging, exe, flags)
  if (!flags.dryRun) await mkdir(`${staging}/bin`)
  say(flags, `copy ${exe} -> bin/jsrex`)
  if (!flags.dryRun) await copy_path(exe, `${staging}/bin/jsrex`)
  if (!flags.dryRun) await chmod(`${staging}/bin/jsrex`, 0o755).catch(the_error)
}

const copy_compiled = async (staging, exe, flags) => {
  if (!flags.dryRun) await mkdir(`${staging}/bin`)
  say(flags, `copy ${exe} -> bin/dominux`)
  if (!flags.dryRun) await copy_path(exe, `${staging}/bin/dominux`)
  if (!flags.dryRun) await chmod(`${staging}/bin/dominux`, 0o755).catch(the_error)
}

const read_first = async (paths) => {
  for (const path of paths) {
    const bytes = await readFile(path).catch(the_error)
    if (!(bytes instanceof Error)) return { path, bytes }
  }
  return null
}

const matches_hash = async (library, path) => {
  if (library.sha256 === null || library.sha256 === undefined) return true
  const actual = await sha256_file(path).catch(the_error)
  return !(actual instanceof Error) && actual === String(library.sha256).toLowerCase()
}

export const copy_share_docs = async (staging, flags = {}, { source = BUNDLE_ROOT } = {}) => {
  const target = share_root(staging)
  const copied = []
  for (const item of DOC_ITEMS) {
    const bytes = await readFile(`${source}/${item}`).catch(the_error)
    if (bytes instanceof Error) continue
    say(flags, `copy ${item}`)
    if (!flags.dryRun) {
      await mkdir(target).catch(the_error)
      await writeFile(`${target}/${item}`, bytes)
    }
    copied.push(item)
  }
  return copied
}

export const copy_libraries = async (staging, flags = {}, { share = SOURCE_SHARE, libraries = NATIVE_LIBS } = {}) => {
  if (!flags.dryRun) await mkdir(`${staging}/lib`).catch(the_error)
  const copied = []
  for (const library of libraries) {
    const names = [library.name, ...(library.aliases ?? [])]
    const found = await read_first(names.map((name) => `${share}/native/${name}`))
    if (found === null) {
      const required = library.required !== undefined ? library.required : library.name === SHIM_NAME
      if (required) {
        console.warn(`dominux: native/${library.name} not built; run \`make -C native\` before installing`)
      }
      continue
    }
    if (!await matches_hash(library, found.path)) {
      console.warn(`dominux: ${found.path} does not match the manifest sha256; skipping`)
      continue
    }
    say(flags, `copy ${found.path} -> lib/${library.name}`)
    if (!flags.dryRun) await writeFile(`${staging}/lib/${library.name}`, found.bytes)
    copied.push(library.name)
  }
  return copied
}

const copy_modules = async (staging, flags) => {
  const text = await readFile(`${SOURCE_SHARE}/modules/modules.manifest`, { encoding: 'utf8' }).catch(the_error)
  if (text instanceof Error) return 0
  const names = module_names(text)
  say(flags, `copy modules -> bin/modules (${names.length})`)
  if (flags.dryRun) return names.length
  await mkdir(`${staging}/bin/modules`)
  await writeFile(`${staging}/bin/modules/modules.manifest`, text)
  let copied = 0
  for (const name of names) {
    const bytes = await readFile(`${SOURCE_SHARE}/modules/${name}`).catch(the_error)
    if (bytes instanceof Error) continue
    await writeFile(`${staging}/bin/modules/${name}`, bytes)
    await chmod(`${staging}/bin/modules/${name}`, 0o755).catch(the_error)
    copied += 1
  }
  return copied
}

const ensure_wrapper = async (staging, flags) => {
  if (is_compiled()) return
  const path = `${staging}/bin/dominux`
  if (await exists(path)) return
  say(flags, 'write bin/dominux wrapper')
  if (flags.dryRun) return
  await writeFile(path, WRAPPER)
  await chmod(path, 0o755).catch(the_error)
}

const publish = async (staging, prefix, version, flags) => {
  const target = version_root(prefix, version)
  if (!flags.dryRun) await mkdir(versions_dir(prefix))
  if (await exists(target)) {
    say(flags, `replace ${target}`)
    if (!flags.dryRun) await remove(`${target}.old`, { recursive: true }).catch(the_error)
    if (!flags.dryRun) await rename(target, `${target}.old`)
  }
  say(flags, `move ${staging} -> ${target}`)
  if (flags.dryRun) return true
  const moved = await rename(staging, target).then(() => true, the_error)
  if (moved === false) {
    await rename(`${target}.old`, target).catch(the_error)
    console.error('dominux: could not move the staging tree into place')
    return false
  }
  await remove(`${target}.old`, { recursive: true }).catch(the_error)
  return true
}

export const write_install_manifest = async (staging, meta = {}, { version = VERSION, flags = {} } = {}) => {
  if (flags.dryRun) return null
  await mkdir(share_root(staging)).catch(the_error)
  const manifest = await build_manifest(staging, {
    version,
    commit: meta.commit,
    builtAt: meta.builtAt,
    sourceDateEpoch: meta.sourceDateEpoch,
    tools: meta.tools,
  })
  await write_manifest(staging, manifest)
  return manifest
}

const install_service = async (flags) => {
  if (flag_set(flags, 'noService')) return
  if (flags.dryRun) {
    console.log('would: install systemd units (use --no-service to skip)')
    return
  }
  const { run: service_run } = await import('./service.js')
  const scope = flag_set(flags, 'system') ? 'system' : 'user'
  const code = await service_run(['install'], { scope, prefix: flags.prefix }).catch(the_error)
  if (code instanceof Error || code !== 0) {
    console.warn('dominux: systemd units were not enabled; run `dominux service install`')
  }
}

const announce_dm = (flags, prefix) => {
  if (!flag_set(flags, 'system')) return
  say(flags, `display manager: sudo ${prefix}/current/bin/dominux dm enable --now --prefix ${prefix}`)
}

const is_root = async () => (await run_trimmed(['id', '-u'])) === '0'

const install_pam = async (flags) => {
  if (flags.dryRun) {
    console.log(`would: install ${PAM_PATH} (needs root)`)
    return
  }
  if (!await is_root()) {
    console.warn(`dominux: not root; ${PAM_PATH} was not installed (run \`sudo dominux dm install\` after this)`)
    return
  }
  const text = await read_pam_service()
  if (text instanceof Error) {
    console.warn(`dominux: ${PAM_PATH} source is missing; PAM login will fall back to su`)
    return
  }
  const installed = await stage_text(PAM_PATH, text)
  if (installed instanceof Error) {
    console.warn(`dominux: could not install ${PAM_PATH}: ${installed.message}`)
    return
  }
  console.log(`dominux: installed ${PAM_PATH}`)
}

export const run_install = async (flags = {}) => {
  const prefix = data_dir(flags)
  const meta = (await read_manifest_share(SOURCE_SHARE)) ?? {}
  const version = meta.version ?? VERSION
  const staging = `${versions_dir(prefix)}/.install-${await self_pid()}`

  if (await running_version(version)) {
    console.error(`dominux: version ${version} is running; stop the session before reinstalling`)
    return 1
  }

  console.log(`dominux: installing ${version} into ${version_root(prefix, version)}`)
  if (!flags.dryRun) await remove(staging, { recursive: true }).catch(the_error)
  if (!flags.dryRun) await mkdir(staging)

  if (!is_compiled()) await copy_tree(staging, flags)
  if (is_compiled()) await copy_share_docs(staging, flags)
  await copy_binary(staging, flags)
  await copy_libraries(staging, flags)
  await copy_modules(staging, flags)
  await ensure_wrapper(staging, flags)
  await write_install_manifest(staging, meta, { version, flags })

  if (!await publish(staging, prefix, version, flags)) return 1
  await install_pam(flags)
  if (flags.dryRun) return 0

  await mkdir(`${env('HOME') ?? '/'}/.local/bin`).catch(the_error)
  await mkdir(prefix).catch(the_error)
  const linked = await instantiate(prefix, version)
  if (!linked) {
    console.error('dominux: could not update the current/bin links')
    return 1
  }
  console.log(`dominux: ${version} installed; run \`dominux doctor\``)
  await install_service(flags)
  announce_dm(flags, prefix)
  return 0
}

export const run = async (argv, flags = {}) => run_install(flags)

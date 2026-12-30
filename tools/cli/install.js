import { chmod, env, mkdir, readFile, remove, rename, writeFile } from 'rt:io'
import { STATE_DIR, VERSION } from './paths.js'

import { PAM_PATH, read_pam_service } from './pam.js'
import { stage_text } from './stage.js'
import { sha256_file } from './manifest.js'
import {
  build_manifest,
  BUNDLE_ROOT,
  copy_path,
  data_dir,
  DOC_ITEMS,
  exe_path,
  flag_set,
  install_prefix_of,
  instantiate,
  is_compiled,
  module_names,
  NATIVE_LIBS,
  pid_alive,
  read_lock,
  read_manifest_share,
  self_pid,
  share_root,
  SHIM_NAME,
  SOURCE_SHARE,
  stat_of,
  TREE_ITEMS,
  version_root,
  versions_dir,
  write_manifest,
} from './layout.js'
import { install_bootsplash } from './install-bootsplash.js'
import { install_manager } from './install-manager.js'
import { needs_root, sys_root, under, warn_root } from './system-root.js'
import { as_true, the_error } from '../../src/async.js'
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
  return lock !== null && lock.version === version && await pid_alive(lock.pid)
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
  if ((await stat_of(exe)) instanceof Error) {
    console.warn(`dominux: runtime binary not found at ${exe}; the install cannot start`)
    return
  }
  const name = is_compiled() ? 'dominux' : 'jsrex'
  if (!flags.dryRun) await mkdir(`${staging}/bin`)
  say(flags, `copy ${exe} -> bin/${name}`)
  if (!flags.dryRun) await copy_path(exe, `${staging}/bin/${name}`)
  if (!flags.dryRun) await chmod(`${staging}/bin/${name}`, 0o755).catch(the_error)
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
  const target = share_root(staging), copied = []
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
    const found = await read_first([library.name, ...(library.aliases ?? [])].map((name) => `${share}/native/${name}`))
    if (found === null) {
      if (library.required !== undefined ? library.required : library.name === SHIM_NAME) {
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
  if (await rename(staging, target).then(as_true, the_error) === false) {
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
  const code = await service_run(['install'], {
    scope: flag_set(flags, 'system') ? 'system' : 'user',
    prefix: flags.prefix,
  }).catch(the_error)
  if (code instanceof Error || code !== 0) {
    console.warn('dominux: systemd units were not enabled; run `dominux service install`')
  }
}
export const install_pam = async (flags) => {
  const root = sys_root(flags), path = under(root, PAM_PATH)
  if (await needs_root(flags)) {
    console.warn(`dominux: not root; ${path} was not installed (run \`sudo dominux dm install\` after this)`)
    return
  }
  if (flags.dryRun) {
    console.log(`would: install ${path}`)
    return
  }
  const text = await read_pam_service({ root })
  if (text instanceof Error) {
    console.warn(`dominux: ${path} source is missing; PAM login will fall back to su`)
    return
  }
  await mkdir(path.slice(0, path.lastIndexOf('/'))).catch(the_error)
  const installed = await stage_text(path, text)
  if (installed instanceof Error) {
    console.warn(`dominux: could not install ${path}: ${installed.message}`)
    return
  }
  console.log(`dominux: installed ${path}`)
}
export const install_system = async (flags = {}) => {
  const wants_manager = flag_set(flags, 'manager'), wants_splash = flag_set(flags, 'bootsplash')
  if (!wants_manager && !wants_splash) return 0
  if (await needs_root(flags)) {
    warn_root(flags, 'installing the display manager and boot splash')
    return 0
  }
  if (wants_manager) {
    const code = await install_manager(flags)
    if (code !== 0) return code
  }
  return wants_splash ? await install_bootsplash(flags) : 0
}
const run_install = async (flags = {}) => {
  const prefix = await install_prefix_of(flags)
  const scoped = { ...flags, prefix }
  const meta = (await read_manifest_share(SOURCE_SHARE)) ?? {}
  const version = meta.version ?? VERSION
  const staging = `${versions_dir(prefix)}/.install-${await self_pid()}`
  if (await running_version(version)) {
    console.error(`dominux: version ${version} is running; stop the session before reinstalling`)
    return 1
  }
  console.log(`dominux: installing ${version} into ${version_root(prefix, version)}`)
  if (!scoped.dryRun) await remove(staging, { recursive: true }).catch(the_error)
  if (!scoped.dryRun) await mkdir(staging)
  if (is_compiled()) await copy_share_docs(staging, scoped)
  else await copy_tree(staging, scoped)
  await copy_binary(staging, scoped)
  await copy_libraries(staging, scoped)
  await copy_modules(staging, scoped)
  await ensure_wrapper(staging, scoped)
  await write_install_manifest(staging, meta, { version, flags: scoped })
  if (!await publish(staging, prefix, version, scoped)) return 1
  await install_pam(scoped)
  if (scoped.dryRun) {
    await install_system(scoped)
    return 0
  }
  await mkdir(`${env('HOME') ?? '/'}/.local/bin`).catch(the_error)
  await mkdir(prefix).catch(the_error)
  if (!await instantiate(prefix, version)) {
    console.error('dominux: could not update the current/bin links')
    return 1
  }
  console.log(`dominux: ${version} installed; run \`dominux doctor\``)
  await install_service(scoped)
  const integration = await install_system(scoped)
  if (flag_set(scoped, 'system') && !flag_set(scoped, 'manager')) {
    say(scoped, `display manager: sudo ${prefix}/current/bin/dominux dm enable --now --prefix ${prefix}`)
  }
  return integration
}
export const run = async (argv, flags = {}) => run_install(flags)

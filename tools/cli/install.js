// install — place this tree under versions/<version> and point current at it.

import { mkdir, chmod, remove, rename, writeFile, env } from 'rt:io'
import { VERSION, STATE_DIR } from './paths.js'
import {
  TREE_ITEMS,
  SOURCE_SHARE,
  SERVER_BINARY,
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
  const server = `${exe.replace(/\/[^/]*$/, '')}/${SERVER_BINARY}`
  if (!await exists(server)) {
    console.warn(`dominux: ${server} is missing; the session cannot start the server`)
    return
  }
  say(flags, `copy ${server} -> bin/${SERVER_BINARY}`)
  if (!flags.dryRun) await copy_path(server, `${staging}/bin/${SERVER_BINARY}`)
  if (!flags.dryRun) await chmod(`${staging}/bin/${SERVER_BINARY}`, 0o755).catch(the_error)
}

const copy_library = async (staging, flags) => {
  const candidates = [`${SOURCE_SHARE}/native/libdominux.so.1`, `${SOURCE_SHARE}/native/libdominux.so`]
  const from = await first_existing(candidates)
  if (from === null) {
    console.warn('dominux: native/libdominux.so.1 not built; run `make -C native` before installing')
    return
  }
  if (!flags.dryRun) await mkdir(`${staging}/lib`)
  say(flags, `copy ${from} -> lib/libdominux.so.1`)
  if (!flags.dryRun) await copy_path(from, `${staging}/lib/libdominux.so.1`)
}

const first_existing = async (paths) => {
  for (const path of paths) if (await exists(path)) return path
  return null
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

  await copy_tree(staging, flags)
  await copy_binary(staging, flags)
  await copy_library(staging, flags)
  await ensure_wrapper(staging, flags)

  if (!flags.dryRun) {
    const manifest = await build_manifest(staging, {
      version,
      commit: meta.commit,
      builtAt: meta.builtAt,
      sourceDateEpoch: meta.sourceDateEpoch,
      tools: meta.tools,
    })
    await write_manifest(staging, manifest)
  }

  if (!await publish(staging, prefix, version, flags)) return 1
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

import { env } from 'rt:io'
import { COMPONENTS } from './components.js'
import { bundle_binaries, path_binaries, present_paths, present_sockets } from './assets.js'
import { current_identity } from '../../src/service/privileges.js'
export const INHERITED_SOCKETS = Object.freeze(['bus', 'pipewire-0', 'pulse/native'])
export const INHERITED_ENV = Object.freeze(['DBUS_SESSION_BUS_ADDRESS', 'PIPEWIRE_REMOTE', 'PULSE_SERVER'])
export const LIVE_SOCKETS = Object.freeze(['/run/dbus/system_bus_socket', '/var/run/dbus/system_bus_socket'])
const component_paths = () => Object.values(COMPONENTS).flatMap((component) => component.paths ?? [])
const probe_files = async (share, runtime) => {
  const binaries = await path_binaries(env('PATH'))
  const paths = await present_paths(component_paths())
  const live_sockets = await present_paths(LIVE_SOCKETS)
  const bundle = await bundle_binaries(share, Object.keys(COMPONENTS))
  const sockets = await present_sockets(runtime, INHERITED_SOCKETS)
  return { binaries, paths, live_sockets, bundle, sockets }
}
const probe_inherited = (sockets) => {
  const inheritedBus = sockets.has('bus') || typeof env('DBUS_SESSION_BUS_ADDRESS') === 'string'
  const inherited = Object.fromEntries(INHERITED_ENV.map((key) => [key, env(key)]))
  return { inheritedBus, env: inherited }
}
export const probe_context = async (
  { share, runtime, session_runtime = runtime, nested = false, prefer = null, uid = undefined, identity = undefined },
) => {
  const files = await probe_files(share, runtime)
  const inherited = probe_inherited(files.sockets)
  const who = await current_identity({ uid, identity })
  return {
    nested,
    binaries: files.binaries,
    paths: files.paths,
    bundle: files.bundle,
    sockets: files.sockets,
    live_sockets: files.live_sockets,
    inheritedBus: inherited.inheritedBus,
    prefer,
    env: inherited.env,
    runtime: session_runtime,
    uid: who.uid,
  }
}

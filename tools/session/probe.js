// probe — read the host once and hand the resolver a plain context. The
// session and the doctor share this so they always agree on what is present.

import { env } from 'rt:io'
import { COMPONENTS } from './components.js'
import { bundle_binaries, path_binaries, present_paths, present_sockets } from './assets.js'
import { current_identity } from '../../src/service/privileges.js'

export const INHERITED_SOCKETS = Object.freeze(['bus', 'pipewire-0', 'pulse/native'])
export const INHERITED_ENV = Object.freeze(['DBUS_SESSION_BUS_ADDRESS', 'PIPEWIRE_REMOTE', 'PULSE_SERVER'])
export const LIVE_SOCKETS = Object.freeze(['/run/dbus/system_bus_socket', '/var/run/dbus/system_bus_socket'])

const component_paths = () => Object.values(COMPONENTS).flatMap((component) => component.paths ?? [])

export const probe_context = async ({ share, runtime, session_runtime = runtime, nested = false, prefer = null, uid = undefined, identity = undefined }) => {
  const binaries = await path_binaries(env('PATH'))
  const paths = await present_paths(component_paths())
  const live_sockets = await present_paths(LIVE_SOCKETS)
  const bundle = await bundle_binaries(share, Object.keys(COMPONENTS))
  const sockets = await present_sockets(runtime, INHERITED_SOCKETS)
  const inheritedBus = sockets.has('bus') || typeof env('DBUS_SESSION_BUS_ADDRESS') === 'string'
  const inherited = Object.fromEntries(INHERITED_ENV.map((key) => [key, env(key)]))
  const who = await current_identity({ uid, identity })
  return {
    nested, binaries, paths, bundle, sockets, live_sockets, inheritedBus, prefer, env: inherited,
    runtime: session_runtime, uid: who.uid,
  }
}

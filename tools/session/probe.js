// probe — read the host once and hand the resolver a plain context. The
// session and the doctor share this so they always agree on what is present.

import { env } from 'rt:io'
import { COMPONENTS } from './components.js'
import { bundle_binaries, path_binaries, present_sockets } from './assets.js'

export const INHERITED_SOCKETS = Object.freeze(['bus', 'pipewire-0', 'pulse/native'])
export const INHERITED_ENV = Object.freeze(['DBUS_SESSION_BUS_ADDRESS', 'PIPEWIRE_REMOTE', 'PULSE_SERVER'])

export const probe_context = async ({ share, runtime, nested = false, prefer = null }) => {
  const binaries = await path_binaries(env('PATH'))
  const bundle = await bundle_binaries(share, Object.keys(COMPONENTS))
  const sockets = await present_sockets(runtime, INHERITED_SOCKETS)
  const inheritedBus = sockets.has('bus') || typeof env('DBUS_SESSION_BUS_ADDRESS') === 'string'
  const inherited = Object.fromEntries(INHERITED_ENV.map((key) => [key, env(key)]))
  return { nested, binaries, bundle, sockets, inheritedBus, prefer, env: inherited }
}

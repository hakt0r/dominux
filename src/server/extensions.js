// extensions — bind each handler module to the wire metadata and a major opcode.

import { EXTENSIONS } from 'rt:x11/server/protocol/extensions.js'
import { MODULES } from '../ext/index.js'

// DRI3 hands out a render node fd and GLX direct rendering rides on it, so
// both work wherever a client can reach the GPU. Only nesting a screen inside
// another X server forwards the request to the host and hides them.
const OWNS_DRM_NODE = (state) =>
  state.config.nested !== true

const GATE = new Map([
  ['GLX', OWNS_DRM_NODE],
  ['DRI3', OWNS_DRM_NODE],
])

export const advertised = (state, name) => {
  const when = GATE.get(name)
  return when === undefined || when(state)
}

/**
 * Assign majors sequentially from 128 in the order of EXTENSIONS, then verify
 * every module has a matching wire record. A missing module is a startup
 * failure, not a lazy import. Majors never move: an unadvertised extension
 * keeps its opcode out of byMajor so a request for it becomes BadRequest.
 */
export const install_extensions = (state) => {
  const by_name = new Map(MODULES.map((extension) => [extension.name, extension]))
  const by_major = new Map()
  const by_name_entry = new Map()
  let major = 128
  for (const wire of EXTENSIONS) {
    const extension = by_name.get(wire.name)
    if (extension === undefined) throw new Error(`dominux: no handler for extension ${wire.name}`)
    const entry = {
      name: wire.name,
      major,
      version: wire.version,
      firstEvent: wire.firstEvent ?? 0,
      firstError: wire.firstError ?? 0,
      extension,
    }
    if (advertised(state, wire.name)) {
      by_major.set(major, entry)
      by_name_entry.set(wire.name, entry)
      for (const alias of extension.aliases ?? []) by_name_entry.set(alias, entry)
    }
    major += 1
  }
  state.byMajor = by_major
  state.byName = by_name_entry
  state.extensions = by_name_entry
  return state
}

export const query_extension = (state, name) => state.byName.get(name) ?? null

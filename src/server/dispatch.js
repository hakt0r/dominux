// dispatch — bind the shared core handlers and ctx factory to the shared router.

import { CORE } from 'rt:x11/server/protocol/opcodes.js'
import { CORE_HANDLERS, create_dispatch, make_ctx } from 'rt:x11/server'

const base = create_dispatch({ core: CORE_HANDLERS, make_ctx })
const NAMES = Object.fromEntries(Object.entries(CORE).map(([name, value]) => [value, name]))
const seen = new Map()

const detail = (request) => {
  if (request.opcode !== CORE.GetProperty) return ''
  const view = new DataView(request.packet.buffer, request.packet.byteOffset, request.packet.byteLength)
  return ` win=0x${view.getUint32(4, true).toString(16)} prop=0x${view.getUint32(8, true).toString(16)} type=0x${view.getUint32(12, true).toString(16)} off=${view.getUint32(16, true)} len=${view.getUint32(20, true)}`
}

export const dispatch = (state, client, request) => {
  const result = base(state, client, request)
  const name = NAMES[request.opcode] ?? state.byMajor?.get(request.opcode)?.name ?? '?'
  const extra = detail(request)
  const key = `${client.id}:${name}:${extra}`
  const count = (seen.get(key) ?? 0) + 1
  seen.set(key, count)
  if (count <= 3 || count % 1000 === 0) {
    const atoms = state.atoms
    const view = extra === '' ? null : new DataView(request.packet.buffer, request.packet.byteOffset, request.packet.byteLength)
    const prop = view === null ? 0 : view.getUint32(8, true)
    const typ = view === null ? 0 : view.getUint32(12, true)
    const pname = atoms?.name?.(prop) ?? ''
    const tname = atoms?.name?.(typ) ?? ''
    const rlen = result === null || result === undefined ? 0 : result.length
    const hex = pname === '_NET_WM_WINDOW_TYPE' && count <= 2 && result ? Array.from(result.subarray(0, 40)).map((b) => b.toString(16).padStart(2, '0')).join('') : ''
    console.error(`XTRACE c=${client.id} seq=${request.seq} op=${request.opcode} data=${request.data} name=${name}${extra} pname=${pname} tname=${tname} reply=${rlen} n=${count} hex=${hex}`)
  }
  return result
}

// dispatch — core opcode switch plus extension routing.

import { CORE } from '../protocol/opcodes.js'
import { CORE_HANDLERS } from './core/index.js'
import { make_ctx } from './ctx.js'

const route = (state, client, req, ctx) => {
  if (req.opcode === CORE.NoOperation) return null
  const handler = CORE_HANDLERS[req.opcode]
  if (handler !== undefined) return handler(ctx)
  if (req.opcode >= 128) {
    const entry = state.byMajor.get(req.opcode)
    if (entry === undefined) return ctx.bad()
    const ext_ctx = make_ctx(state, client, req, entry)
    return entry.extension.handle(ext_ctx)
  }
  return ctx.bad()
}

export const dispatch = (state, client, req) => {
  const ctx = make_ctx(state, client, req)
  const result = route(state, client, req, ctx)
  const tag = result !== null && result[0] === 0 ? 'ERR' : 'REQ'
  const value = result !== null && result[0] === 0 ? ` code=${result[1]} value=${(result[4] | (result[5] << 8) | (result[6] << 16) | (result[7] << 24)) >>> 0}` : ''
  console.log(`${tag} c=${client.id} op=${req.opcode} d=${req.data} seq=${req.seq}${value}`)
  return result
}

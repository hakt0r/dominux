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

const note_close_down_mode = (client, req) => {
  if (req.opcode === CORE.SetCloseDownMode) client.closeDownMode = req.data & 0xff
  return null
}

export const dispatch = (state, client, req) => {
  note_close_down_mode(client, req)
  const ctx = make_ctx(state, client, req)
  return route(state, client, req, ctx)
}

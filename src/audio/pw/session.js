import { attempt } from '../../async.js'
import { PW_PERM_ALL, PW_TYPE_INTERFACE_Client, PW_VERSION_CLIENT } from './constants.js'
import { send_core_error } from './args.js'
import { pod_bytes } from './pod.js'
import { add_global } from './registry.js'
import { create_session_outbox } from '../session_outbox.js'
import { create_reader, create_writer, PROTOCOL_VERSION } from './wire.js'
import { dispatch_frame } from './session_dispatch.js'
const DEFAULT_MAX_OUTBOX = 256 * 1024
const client_props = (options, server) => ({
  'pipewire.protocol': 'protocol-native',
  'pipewire.sec.socket': 'pipewire-0',
  'pipewire.sec.pid': String(options.pid ?? 0),
  'pipewire.sec.uid': String(options.uid ?? 0),
  'pipewire.sec.gid': String(options.gid ?? 0),
  'core.name': `pipewire-${server.core?.info?.user_name ?? 'user'}-${options.pid ?? 0}`,
  ...(options.props ?? {}),
})
export const create_pw_session = (server, options = {}) => {
  const max_outbox = Number.isInteger(options.max_outbox) && options.max_outbox > 0
    ? options.max_outbox
    : DEFAULT_MAX_OUTBOX
  const reader = create_reader()
  const writer = create_writer({ version: PROTOCOL_VERSION })
  const outbox = create_session_outbox(writer, 'pw')
  const session = {
    server,
    conn: options.conn ?? null,
    peer_uid: options.peer_uid ?? null,
    resources: new Map(),
    client: null,
    coreVersion: PROTOCOL_VERSION,
    phase: 'ready',
    closed: false,
    closing: false,
    overflowed: false,
    close_reason: null,
    max_outbox,
  }
  const client = { kind: 'client', props: client_props(options, server), change_mask: 1, session }
  add_global(server, {
    type: PW_TYPE_INTERFACE_Client,
    version: PW_VERSION_CLIENT,
    permissions: PW_PERM_ALL,
    props: client.props,
    object: client,
    kind: 'client',
  })
  session.client = client
  server.sessions.push(session)
  const pending_bytes = outbox.pending_bytes
  const enforce_limit = () => {
    if (pending_bytes() <= max_outbox) return null
    session.overflowed = true
    session.closing = true
    session.close_reason = new Error('pw: client output queue overflow')
    return session.close_reason
  }
  const send = (id, opcode, payload, fds = []) => {
    if (session.closed || session.overflowed) return session.close_reason ?? new Error('pw: session closed')
    const bytes = payload instanceof Uint8Array ? payload : pod_bytes(payload)
    const failure = writer.write_message({ id, opcode, payload: bytes, fds })
    if (failure instanceof Error) return failure
    return enforce_limit()
  }
  const close_now = (reason) => {
    session.closed = true
    session.closing = true
    session.close_reason = reason instanceof Error ? reason : new Error(String(reason ?? 'pw: closed'))
    return { ok: false, close: true, error: session.close_reason }
  }
  const feed = async (bytes, fds = []) => {
    if (session.closed) return { ok: false, close: true, error: session.close_reason }
    const fed = reader.feed(bytes, fds)
    if (fed instanceof Error) return close_now(fed)
    let frames = 0
    for (;;) {
      const next = reader.next()
      if (!next.ok) {
        if (next.partial) break
        return close_now(next.error)
      }
      const frame = next.value
      frames += 1
      writer.set_version(frame.version ?? PROTOCOL_VERSION)
      const dispatched = await attempt(() => dispatch_frame(session, frame))
      if (dispatched instanceof Error) send_core_error(session, frame.id, frame.seq, dispatched)
      if (session.closed || session.overflowed) break
    }
    return { ok: true, frames, closing: session.closing, pending_bytes: pending_bytes() }
  }
  return Object.assign(session, { send, pending_bytes, feed, flush: outbox.flush, close_now })
}
export { dispatch_frame }

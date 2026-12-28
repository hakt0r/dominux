import { attempt } from '../async.js'
export const create_session_outbox = (writer, prefix) => {
  let outbuf = { bytes: new Uint8Array(0), ancillaries: [] }
  const pending_bytes = () => writer.pending_bytes() + outbuf.bytes.length
  const flush = async (transport, handle, limit) => {
    if (outbuf.bytes.length === 0) {
      const chunk = writer.drain(limit)
      if (chunk instanceof Error) return chunk
      outbuf = { bytes: chunk.bytes, ancillaries: chunk.ancillaries }
    }
    if (outbuf.bytes.length === 0) return 0
    const result = await attempt(() => transport.write(handle, outbuf.bytes, outbuf.ancillaries))
    if (result instanceof Error) return result
    if (!Number.isInteger(result) || result < 0) return new Error(`${prefix}: invalid transport write result`)
    if (result === 0) return 0
    const written = Math.min(result, outbuf.bytes.length)
    outbuf = {
      bytes: outbuf.bytes.slice(written),
      ancillaries: outbuf.ancillaries
        .filter((entry) => entry.offset >= written)
        .map((entry) => ({ offset: entry.offset - written, fds: entry.fds })),
    }
    return written
  }
  return { pending_bytes, flush }
}

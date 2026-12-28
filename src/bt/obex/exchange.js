const the_error = (error) => error

const concat = (left, right) => {
  if (left.length === 0) return right
  const out = new Uint8Array(left.length + right.length)
  out.set(left, 0)
  out.set(right, left.length)
  return out
}

const packet_length = (buffer) => {
  if (buffer.length < 3) return null
  const total = (buffer[1] << 8) | buffer[2]
  return total >= 3 ? total : null
}

export const create_channel_exchange = ({ channel, timeout_ms = 5000 } = {}) => {
  let pending = new Uint8Array(0)
  let waiter = null

  const deliver = (chunk) => {
    if (!(chunk instanceof Uint8Array)) return
    pending = concat(pending, chunk)
    if (waiter === null) return
    const total = packet_length(pending)
    if (total === null || pending.length < total) return
    const frame = pending.slice(0, total)
    pending = pending.slice(total)
    const resolve = waiter.resolve
    waiter.timer !== null && clearTimeout(waiter.timer)
    waiter = null
    resolve(frame)
  }

  if (channel !== null && typeof channel.on_data === 'function') channel.on_data(deliver)

  const send = async (frame) => {
    if (channel === null || typeof channel.send !== 'function') return new Error('obex: no channel configured')
    if (waiter !== null) return new Error('obex: request already in flight')
    const { promise, resolve } = Promise.withResolvers()
    const timer = setTimeout(() => {
      if (waiter === null) return
      waiter = null
      resolve(new Error('obex: request timed out'))
    }, Math.max(1, timeout_ms))
    waiter = { resolve, timer }
    const sent = await Promise.resolve().then(() => channel.send(frame)).catch(the_error)
    if (sent instanceof Error) {
      clearTimeout(timer)
      waiter = null
      return sent
    }
    if (typeof channel.pump === 'function') {
      Promise.resolve().then(() => channel.pump()).catch(the_error)
    }
    return promise
  }

  return send
}

import { FD, waitAny } from 'rt:os'
const READ_EVENTS = FD.READABLE | FD.ERROR | FD.HANGUP | FD.PEER_HANGUP
const abort_never = (signal) =>
  new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve('aborted')
      return
    }
    signal?.addEventListener?.('abort', () => resolve('aborted'), { once: true })
  })
export const wait_connection = (connection, signal) => {
  if (connection === null || connection === undefined) return abort_never(signal)
  if (Number.isInteger(connection.fd) && connection.fd >= 0) {
    return waitAny([{ fd: connection.fd, events: READ_EVENTS }], { signal })
  }
  if (typeof connection.wait_event === 'function') return connection.wait_event(signal)
  if (typeof connection.wait === 'function') return connection.wait(signal)
  return abort_never(signal)
}
export const wait_connections = async (connections, signal) => {
  const entries = Object.values(connections ?? {}).filter((item) => item !== null && item !== undefined)
  const fds = []
  const tasks = []
  for (const connection of entries) {
    if (Number.isInteger(connection.fd) && connection.fd >= 0) {
      fds.push({ fd: connection.fd, events: READ_EVENTS })
      continue
    }
    if (typeof connection.wait_event === 'function') {
      tasks.push(Promise.resolve().then(() => connection.wait_event(signal)))
      continue
    }
    if (typeof connection.wait === 'function') {
      tasks.push(Promise.resolve().then(() => connection.wait(signal)))
    }
  }
  if (fds.length > 0) return waitAny(fds, { signal })
  if (tasks.length > 0) return Promise.race(tasks)
  return abort_never(signal)
}

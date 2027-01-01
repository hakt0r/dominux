import { the_error } from '../../async.js'
export const POLLIN = 1, POLLOUT = 4, POLLERR = 8, POLLHUP = 16
const entry_at = (entries, index, fd, events, key, label) => {
  const entry = entries[index] ?? (entries[index] = { fd: 0, events: 0, key: null, label: '' })
  Object.assign(entry, { fd, events, key, label })
  return index + 1
}
export const woken_of = (entries, count, ready) => {
  const woken = []
  for (let index = 0; index < count; index++) {
    const entry = entries[index]
    const events = ready.get(entry.key ?? entry.fd) ?? 0
    if (events !== 0) woken.push([entry.label, events])
  }
  return woken
}
export const fill_entries = (entries, listeners, state, display, wayland) => {
  let count = 0
  for (const listener of listeners) {
    if (!(listener.fd >= 0)) continue
    count = entry_at(entries, count, listener.fd, POLLIN, listener, 'listen')
  }
  for (const client of state.clients) {
    if (!(client.fd >= 0)) continue
    count = entry_at(entries, count, client.fd, POLLIN | (client.pending.length > 0 ? POLLOUT : 0), client, 'client')
  }
  for (const entry of display.poll_fds ?? []) {
    if (!(entry.fd >= 0)) continue
    count = entry_at(entries, count, entry.fd, POLLIN, entry, entry.kind ?? 'display')
  }
  const watch = state?.seatDiscovery ?? null, watch_fd = typeof watch?.fd === 'function' ? watch.fd() : -1
  if (Number.isInteger(watch_fd) && watch_fd >= 0) {
    count = entry_at(entries, count, watch_fd, POLLIN, 'seat-uevent', 'seat-uevent')
  }
  if (wayland !== null) count = entry_at(entries, count, wayland.fd, POLLIN, 'wayland', 'wayland')
  return count
}
export const clear_entries = (entries, count) => {
  for (let index = count; index < entries.length; index++) entries[index].key = null
  return null
}
export const wait_entries = async (wait, entries, count, timeout, signal, ready = new Map()) => {
  const by_fd = new Map()
  const fds = []
  for (let index = 0; index < count; index++) {
    const entry = entries[index]
    if (!(entry.fd >= 0)) continue
    const list = by_fd.get(entry.fd) ?? []
    list.push(entry)
    by_fd.set(entry.fd, list)
    fds.push({ fd: entry.fd, events: entry.events })
  }
  ready.clear()
  const woke = await Promise.resolve().then(() => wait(fds, { timeout, signal })).catch(the_error)
  if (woke instanceof Error || !Array.isArray(woke)) return ready
  for (const item of woke) {
    for (const entry of by_fd.get(item.fd) ?? []) ready.set(entry.key ?? entry.fd, item.events)
  }
  return ready
}

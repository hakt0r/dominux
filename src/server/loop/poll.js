export const POLLIN = 1, POLLOUT = 4, POLLERR = 8, POLLHUP = 16, POLL_INTERRUPTED = -2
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
  for (const listener of listeners) count = entry_at(entries, count, listener.fd, POLLIN, listener, 'listen')
  for (const client of state.clients) {
    count = entry_at(entries, count, client.fd, POLLIN | (client.pending.length > 0 ? POLLOUT : 0), client, 'client')
  }
  for (const entry of display.poll_fds ?? []) {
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
export const write_pollfds = async (shim, block, bytes, view, entries, count) => {
  for (let index = 0; index < count; index++) {
    const entry = entries[index]
    view.setInt32(index * 8, entry.fd, true)
    view.setInt16(index * 8 + 4, entry.events, true)
    view.setInt16(index * 8 + 6, 0, true)
  }
  await shim.write_bytes(block, bytes)
  return count * 8
}
export const read_revents = async (shim, block, count, revents) => {
  const bytes = await shim.read_bytes(block, count * 8)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let index = 0; index < count; index++) revents[index] = view.getInt16(index * 8 + 6, true)
  return revents
}

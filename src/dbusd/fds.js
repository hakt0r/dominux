const noop = () => {}

export const create_fd_batch = (fds = [], close_fd = noop) => ({
  fds: [...fds],
  refs: 0,
  released: false,
  close_fd,
})

export const retain_fd_batch = (batch) => {
  if (batch === null || batch === undefined || batch.released) return batch
  batch.refs += 1
  return batch
}

export const close_fd_list = (fds, close_fd = noop) => {
  for (const fd of fds) Promise.resolve().then(() => close_fd(fd)).catch(noop)
}

export const release_fd_batch = (batch) => {
  if (batch === null || batch === undefined || batch.released) return
  if (batch.refs > 0) batch.refs -= 1
  if (batch.refs > 0) return
  batch.released = true
  close_fd_list(batch.fds, batch.close_fd)
}

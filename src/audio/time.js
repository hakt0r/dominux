export const delay = (ms) => {
  const { promise, resolve } = Promise.withResolvers()
  setTimeout(resolve, ms)
  return promise
}
export const abortable = async (task, signal) => {
  if (signal?.aborted === true) return
  if (signal === null || signal === undefined || typeof signal.addEventListener !== 'function') {
    await task
    return
  }
  const aborted = Promise.withResolvers()
  signal.addEventListener('abort', aborted.resolve, { once: true })
  await Promise.race([task, aborted.promise])
}

export const create_name_waiters = (options = {}) => {
  const waiters = new Map()
  const has_owner = options.has_owner ?? (() => false)

  const remove = (name, finish) => {
    const set = waiters.get(name)
    if (set === undefined) return
    set.delete(finish)
    if (set.size === 0) waiters.delete(name)
  }

  const wait = (name, timeout_ms) => {
    if (has_owner(name)) return Promise.resolve(true)
    return new Promise((resolve) => {
      let settled = false
      let timer = null
      const finish = (value) => {
        if (settled) return
        settled = true
        if (timer !== null) clearTimeout(timer)
        remove(name, finish)
        resolve(value)
      }
      if (!waiters.has(name)) waiters.set(name, new Set())
      waiters.get(name).add(finish)
      const limit = Number.isFinite(timeout_ms) && timeout_ms >= 0 ? timeout_ms : 0
      timer = setTimeout(() => finish(false), limit)
    })
  }

  const notify = (name) => {
    const set = waiters.get(name)
    if (set === undefined) return
    for (const finish of [...set]) finish(true)
  }

  const close = () => {
    for (const set of waiters.values()) for (const finish of [...set]) finish(false)
    waiters.clear()
  }

  return { wait, notify, close }
}

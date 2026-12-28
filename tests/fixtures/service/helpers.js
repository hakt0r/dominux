export const flush_microtasks = async () => {
  for (let index = 0; index < 200; index++) await Promise.resolve()
}

export const fake_clock = (start = 0) => {
  let now = start
  let next = 1
  const timers = new Map()
  const advance = async (ms) => {
    const target = now + ms
    for (;;) {
      const due = [...timers.entries()]
        .filter(([, timer]) => timer.at <= target)
        .sort((left, right) => left[1].at - right[1].at || left[0] - right[0])
      if (due.length === 0) break
      const [id, timer] = due[0]
      timers.delete(id)
      now = timer.at
      timer.fn()
      await flush_microtasks()
    }
    now = target
    await flush_microtasks()
  }
  return {
    now: () => now,
    setTimeout: (fn, ms = 0) => {
      const id = next++
      timers.set(id, { at: now + Math.max(0, Number(ms) || 0), fn })
      return id
    },
    clearTimeout: (id) => {
      timers.delete(id)
    },
    advance,
    pending: () => timers.size,
  }
}

export const fake_child = (pid, options = {}) => {
  let resolve_status = null
  let exited = false
  const status = new Promise((resolve) => {
    resolve_status = resolve
  })
  const kills = []
  const exit = (result = { code: 0, signal: null, success: true }) => {
    if (exited) return
    exited = true
    resolve_status(result)
  }
  const child = {
    pid,
    status,
    kills,
    exit,
    kill(signal = 'SIGTERM') {
      kills.push(signal)
      if (options.ignore_sigterm === true && signal !== 'SIGKILL') return
      if (options.ignore_all === true) return
      if (signal === 'SIGKILL') exit({ code: null, signal: 'SIGKILL', success: false })
      else exit({ code: 0, signal: null, success: true })
    },
  }
  return child
}

export const fake_spawn = (options = {}) => {
  const spawned = []
  const errors = options.errors ?? new Map()
  const factory = options.child ?? ((pid) => fake_child(pid, options.child_options ?? {}))
  const spawn = async (unit, context) => {
    spawned.push({ name: unit.name, unit, context })
    if (errors.has(unit.name)) {
      const error = errors.get(unit.name)
      if (error === null) return null
      return error
    }
    return factory(spawned.length, unit, context)
  }
  return { spawned, spawn, names: () => spawned.map((item) => item.name) }
}

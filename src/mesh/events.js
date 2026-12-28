export const create_emitter = () => {
  const handlers = new Map()
  const on = (event, handler) => {
    if (typeof handler !== 'function') return () => {}
    if (!handlers.has(event)) handlers.set(event, new Set())
    handlers.get(event).add(handler)
    return () => handlers.get(event)?.delete(handler)
  }
  const emit = (event, value) => {
    const set = handlers.get(event)
    if (set === undefined) return
    for (const handler of [...set]) {
      const result = handler(value)
      if (result !== null && typeof result === 'object' && typeof result.then === 'function') {
        result.catch((error) => report_async(handlers, event, error))
      }
    }
  }
  return { on, emit }
}

const report_async = (handlers, event, error) => {
  if (event === 'error') return
  const set = handlers.get('error')
  if (set === undefined) return
  for (const handler of [...set]) handler(error instanceof Error ? error : new Error(String(error)))
}

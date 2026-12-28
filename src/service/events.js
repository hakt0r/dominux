// events — supervisor state transitions broadcast to the D-Bus manager and
// any other subscriber, with no direct dependency on the bus.

const noop = () => {}

export const create_event_hub = () => {
  const listeners = new Set()
  return {
    subscribe(listener) {
      if (typeof listener !== 'function') return noop
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    emit(event) {
      for (const listener of [...listeners]) {
        try {
          listener(event)
        } catch (error) {
          void error
        }
      }
    },
    size: () => listeners.size,
  }
}

export const state_event = (previous, next) => {
  if (previous?.active === next.active && previous?.sub === next.sub) return null
  return {
    type: 'state',
    name: next.name,
    old: previous?.active ?? 'inactive',
    new: next.active,
    oldSub: previous?.sub ?? 'dead',
    sub: next.sub,
    reason: next.lastError ?? null,
    record: { ...next },
  }
}

export const failure_event = (previous, next) => {
  if (next.active !== 'failed' || previous?.active === 'failed') return null
  return {
    type: 'failed',
    name: next.name,
    reason: next.lastError ?? 'failed',
    exitCode: Number.isInteger(next.exitCode) ? next.exitCode : 0,
    record: { ...next },
  }
}

export const transitions_of = (previous, next) =>
  [state_event(previous, next), failure_event(previous, next)].filter((event) => event !== null)

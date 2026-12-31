import { noop, the_error } from '../async.js'
import { mark } from './timing.js'
const element_of = (provider) => Object.freeze({ id: provider.id, title: provider.title, ...provider.element() })
const key_of = (provider) => JSON.stringify([element_of(provider), provider.menu()])
export const create_registry = (providers = []) => {
  const list = Object.freeze([...providers])
  const by_id = new Map(list.map((provider) => [provider.id, provider]))
  const listeners = new Set()
  const known = new Map(list.map((provider) => [provider.id, key_of(provider)]))
  const announce = (provider) => {
    const key = key_of(provider)
    if (known.get(provider.id) === key) return
    known.set(provider.id, key)
    for (const listener of [...listeners]) Promise.resolve().then(() => listener(provider.id)).catch(noop)
  }
  const refresh_of = (provider, now, force) => {
    const started = Date.now()
    return Promise.resolve()
      .then(() => provider.refresh(now, force))
      .catch(the_error)
      .then((result) => {
        mark('refresh', `${provider.id} ${Date.now() - started}ms`)
        if (result !== false) announce(provider)
        return result
      })
  }
  const poll = (now = Date.now()) => Promise.all(list.map((provider) => refresh_of(provider, now, false)))
  const refresh = async (now = Date.now()) => {
    const results = await poll(now)
    return results.filter((result) => result instanceof Error).length
  }
  for (const provider of list) {
    if (typeof provider.on_change !== 'function') continue
    try {
      provider.on_change(() => announce(provider))
    } catch (error) {
      console.error('dominux tray: provider change subscription failed', error?.message ?? error)
    }
  }
  const start_act = (id, action, fields) => {
    const provider = by_id.get(String(id))
    if (provider === undefined) return { accepted: false, done: Promise.resolve(false) }
    let outcome
    try {
      outcome = provider.act(action, fields)
    } catch (error) {
      announce(provider)
      return { accepted: false, done: Promise.resolve(false) }
    }
    if (outcome !== null && typeof outcome === 'object' && typeof outcome.then === 'function') {
      // State mutated before the first await is visible immediately; announce again
      // when the provider settles so completion clears optimistic state.
      announce(provider)
      const done = Promise.resolve(outcome).then(
        (result) => {
          announce(provider)
          return result !== false && !(result instanceof Error)
        },
        () => {
          announce(provider)
          return false
        },
      )
      return { accepted: true, done }
    }
    announce(provider)
    const ok = outcome !== false && !(outcome instanceof Error)
    return { accepted: ok, done: Promise.resolve(ok) }
  }
  return Object.freeze({
    list,
    get size() {
      return list.length
    },
    has: (id) => by_id.has(String(id)),
    get: (id) => by_id.get(String(id)) ?? null,
    elements: () => list.map(element_of),
    menu: (id) => {
      const provider = by_id.get(String(id))
      return provider === undefined ? null : provider.menu()
    },
    poll,
    refresh,
    async refresh_one(id, now = Date.now()) {
      const provider = by_id.get(String(id))
      if (provider === undefined) return false
      await refresh_of(provider, now, true)
      return true
    },
    act(id, action, fields = null) {
      return start_act(id, action, fields).accepted
    },
    act_tracked(id, action, fields = null) {
      return start_act(id, action, fields)
    },
    notify(id, options = {}) {
      const provider = by_id.get(String(id))
      if (provider === undefined) return false
      announce(provider)
      if (options.refresh === true) {
        Promise.resolve().then(() => refresh_of(provider, Date.now(), true)).catch(noop)
      }
      return true
    },
    on_change(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  })
}

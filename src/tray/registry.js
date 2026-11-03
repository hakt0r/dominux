// registry — the ordered set of tray elements the bar draws and the click
// dispatcher for their menus. Pure state: no X11, no webview, no timers.

const the_error = (error) => error

export const create_registry = (providers = []) => {
  const list = Object.freeze([...providers])
  const by_id = new Map(list.map((provider) => [provider.id, provider]))

  return Object.freeze({
    list,
    get size() {
      return list.length
    },
    has: (id) => by_id.has(String(id)),
    get: (id) => by_id.get(String(id)) ?? null,
    elements: () =>
      list.map((provider) => Object.freeze({ id: provider.id, title: provider.title, ...provider.element() })),
    menu: (id) => {
      const provider = by_id.get(String(id))
      return provider === undefined ? null : provider.menu()
    },
    async refresh(now = Date.now()) {
      const results = await Promise.all(list.map((provider) => provider.refresh(now).catch(the_error)))
      return results.filter((result) => result instanceof Error).length
    },
    async refresh_one(id, now = Date.now()) {
      const provider = by_id.get(String(id))
      if (provider === undefined) return false
      await provider.refresh(now, true).catch(the_error)
      return true
    },
    async act(id, action, fields = null) {
      const provider = by_id.get(String(id))
      if (provider === undefined) return false
      return provider.act(action, fields)
    },
  })
}

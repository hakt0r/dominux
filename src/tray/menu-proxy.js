import { as_false, noop, the_error } from '../async.js'
export const create_menu_proxy = ({ registry, sni_menus, watcher_of }) => {
  const refresh = async (key, watcher) => {
    const model = await Promise.resolve().then(() => watcher.menu_for(key)).catch(the_error)
    if (!(model instanceof Error) && model !== null && model !== undefined) sni_menus.set(key, model)
    return model
  }
  const refresh_one = async (id) => {
    if (registry.has(id)) return typeof registry.refresh_one === 'function' ? registry.refresh_one(id) : as_false()
    const key = String(id)
    const watcher = watcher_of()
    if (watcher === null) return as_false()
    if (typeof watcher.menu_dirty === 'function' && watcher.menu_dirty(key) !== true) return as_false()
    return refresh(key, watcher)
  }
  const needs_refresh = (id) => {
    if (registry.has(id)) return false
    const watcher = watcher_of()
    if (watcher === null) return false
    return typeof watcher.menu_dirty === 'function' ? watcher.menu_dirty(String(id)) === true : true
  }
  const list = () => {
    const providers = Array.isArray(registry.list) ? registry.list : []
    const taken = new Set(
      providers.map((entry) => String(entry !== null && typeof entry === 'object' ? entry.id : entry)),
    )
    const extra = sni_menus instanceof Map
      ? [...sni_menus.keys()].filter((id) => !taken.has(String(id))).map((id) => ({ id }))
      : []
    return [...providers, ...extra]
  }
  return Object.freeze({
    get list() {
      return list()
    },
    menu: (id) => registry.menu(id) ?? sni_menus.get(String(id)) ?? null,
    on_change: (listener) => (typeof registry.on_change === 'function' ? registry.on_change(listener) : noop),
    refresh_one,
    needs_refresh,
    async act(id, action, fields = null) {
      if (registry.has(id)) return registry.act(id, action, fields)
      const key = String(id)
      const watcher = watcher_of()
      if (watcher === null) return false
      const selected = await Promise.resolve().then(() => watcher.select(key, action)).catch(the_error)
      if (selected instanceof Error || selected === false) return selected
      if (typeof watcher.menu_for === 'function') await refresh(key, watcher)
      return selected
    },
  })
}
export const menu_proxy = create_menu_proxy

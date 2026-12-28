import { icon_hash, icon_sources, item_record } from '../../tray/records.js'
import { send_to_client } from '../../tray/ipc/socket.js'
export const resolve_target = (options) => {
  const explicit = Number(options.icon_target ?? options.target)
  if (Number.isFinite(explicit) && explicit > 0) return Math.trunc(explicit)
  return Number(options.iconSize) > 0 ? Math.trunc(Number(options.iconSize)) : 22
}
const icons_of_records = (records) => {
  const table = new Map()
  for (const record of records) {
    for (const icon of icon_sources(record)) {
      if (icon === null || icon === undefined || !(icon.width > 0) || !(icon.height > 0) || !icon.rgba) continue
      const hash = icon_hash(icon)
      if (!table.has(hash)) {
        table.set(
          hash,
          Object.freeze({
            hash,
            width: icon.width,
            height: icon.height,
            rgba: icon.rgba instanceof Uint8Array ? icon.rgba : Uint8Array.from(icon.rgba),
          }),
        )
      }
    }
  }
  return table
}
export const snapshot_of = (watcher) => {
  const records = watcher === null ? [] : watcher.items()
  const items = records.map(item_record)
  return {
    items,
    icons: icons_of_records(records),
    key: JSON.stringify(items.map((item) => [
      item.key,
      item.id,
      item.title,
      item.status,
      item.icon,
      item.tooltip,
      item.attention,
      item.overlay,
      item.itemIsMenu,
      item.menuAvailable,
      item.orderingIndex,
      item.category,
      item.windowId,
      item.iconThemePath,
      item.xAyatanaLabel,
    ])),
  }
}
export const send_icons = (server, client, table) => {
  if (!(client.context.sent_icons instanceof Set)) client.context.sent_icons = new Set()
  for (const [hash, icon] of table) {
    if (client.context.sent_icons.has(hash)) continue
    const failure = send_to_client(server.state, client, {
      v: 1,
      type: 'icon',
      hash,
      width: icon.width,
      height: icon.height,
    }, icon.rgba)
    if (failure instanceof Error) return
    client.context.sent_icons.add(hash)
  }
}
const CTX_OPTIONS = Object.freeze([
  'bus',
  'watcher',
  'watcher_factory',
  'connect_bus',
  'icon_resolver',
  'resolver',
  'icon_target',
  'target',
  'milli',
  'icon_theme',
  'theme',
  'icon_color',
  'color',
])
export const options_of = (ctx, raw_options) => {
  const from_ctx = Object.fromEntries(CTX_OPTIONS.filter((key) => ctx[key] !== undefined).map((key) => [key, ctx[key]]))
  const deps = ctx.deps !== null && typeof ctx.deps === 'object' ? ctx.deps : {}
  return { ...from_ctx, ...deps, ...(raw_options ?? {}) }
}

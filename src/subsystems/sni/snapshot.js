// snapshot — the watcher's records as a TrayBackend state snapshot plus the
// content-hashed icon table sent as binary frames.

import { icon_hash, icon_sources, item_record } from '../../tray/records.js'

const icons_of_records = (records) => {
  const table = new Map()
  for (const record of records) {
    for (const icon of icon_sources(record)) {
      if (icon === null || icon === undefined || !(icon.width > 0) || !(icon.height > 0) || !icon.rgba) continue
      const hash = icon_hash(icon)
      if (!table.has(hash)) {
        table.set(hash, Object.freeze({
          hash,
          width: icon.width,
          height: icon.height,
          rgba: icon.rgba instanceof Uint8Array ? icon.rgba : Uint8Array.from(icon.rgba),
        }))
      }
    }
  }
  return table
}

export const snapshot_of = (watcher) => {
  const records = watcher === null ? [] : watcher.items()
  const items = records.map(item_record)
  const icons = icons_of_records(records)
  return {
    items,
    icons,
    key: JSON.stringify(items.map((item) => [
      item.key, item.id, item.title, item.status, item.icon, item.tooltip,
      item.attention, item.overlay, item.itemIsMenu, item.menuAvailable,
      item.orderingIndex, item.category, item.windowId, item.iconThemePath, item.xAyatanaLabel,
    ])),
  }
}

// feed — map supervisor state transitions to the boot feed's service lines,
// so the splash sees the same Started/Failed lines without systemd.

import { service_line } from '../backend/journal.js'

export const feed_unit_name = (name) => {
  const text = String(name ?? '')
  if (text === '' || text.includes('.') || text.startsWith('dominux-')) return text
  return `dominux-${text}.service`
}

export const feed_lines_of = (event) => {
  if (event?.type !== 'state') return []
  const line = service_line(feed_unit_name(event.name), event.new)
  return line === null ? [] : [line]
}

export const attach_service_feed = ({ events, push }) => {
  if (typeof events?.subscribe !== 'function' || typeof push !== 'function') return () => {}
  return events.subscribe((event) => {
    for (const line of feed_lines_of(event)) push(line)
  })
}

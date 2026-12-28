import { PRESENT_COMPLETE_KIND, PRESENT_EVENT_MASK, present_event_writer } from 'rt:x11/server/protocol/present.js'
import { contexts } from './state.js'
const present_major = (state) => state.byName?.get('PRESENT')?.major ?? 0
const events_of = (client) =>
  client.presentEvents ?? (client.presentEvents = present_event_writer({ little: client.little }))
export const notify_complete = (state, window, serial, ust, msc, kind, mode) => {
  const major = present_major(state)
  for (const entry of contexts(state, window, PRESENT_EVENT_MASK.CompleteNotify)) {
    const sequence = entry.client.sequence & 0xffff
    entry.client.out.push(
      events_of(entry.client).complete(major, sequence, entry.eid, window, serial, kind, mode, ust, msc),
    )
  }
}
export const notify_pixmap = (state, record, ust, msc, mode) => {
  notify_complete(state, record.window, record.serial, ust, msc, PRESENT_COMPLETE_KIND.Pixmap, mode)
  for (const notify of record.notifies) {
    notify_complete(state, notify.window, notify.serial, ust, msc, PRESENT_COMPLETE_KIND.Pixmap, mode)
  }
}
export const notify_configure = (state, window) => {
  const major = present_major(state)
  const record = {
    window: window.id,
    x: window.x,
    y: window.y,
    width: window.width,
    height: window.height,
    offX: 0,
    offY: 0,
    pixmapWidth: window.width,
    pixmapHeight: window.height,
    pixmapFlags: 0,
  }
  for (const entry of contexts(state, window.id, PRESENT_EVENT_MASK.ConfigureNotify)) {
    const sequence = entry.client.sequence & 0xffff
    entry.client.out.push(events_of(entry.client).configure(major, sequence, entry.eid, record))
  }
  return null
}
export const notify_idle = (state, record) => {
  const major = present_major(state)
  for (const entry of contexts(state, record.window, PRESENT_EVENT_MASK.IdleNotify)) {
    const sequence = entry.client.sequence & 0xffff
    entry.client.out.push(
      events_of(entry.client).idle(
        major,
        sequence,
        entry.eid,
        record.window,
        record.serial,
        record.pixmap,
        record.idleFence,
      ),
    )
  }
}

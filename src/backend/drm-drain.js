// drm-drain — read DRM events from every opened card and route flip
// completions by (card index, CRTC) to the matching head.

import { DRM_EVENT_FLIP_COMPLETE, DRM_EVENT_HOTPLUG } from './drm_common.js'
import { read_drm_events } from './drm.js'
import { active_heads, head_for_crtc, primary_head } from './head-model.js'
import { complete_head_flip } from './head-flip.js'
import { schedule_hotplug } from './hotplug.js'

const HOTPLUG_EVENT_LIMIT = 32
const the_error = (error) => error

export const default_drain_ops = {
  read_events: (fd, cardIndex) => read_drm_events(fd, cardIndex),
}

const card_sources = (backend) => {
  const sources = new Map()
  for (const card of backend?.drms?.values?.() ?? []) {
    const fd = card?.drm?.fd
    if (Number.isInteger(fd) && fd >= 0) sources.set(card.index, fd)
  }
  for (const head of active_heads(backend)) {
    if (sources.has(head.cardIndex)) continue
    if (Number.isInteger(head.cardFd) && head.cardFd >= 0) sources.set(head.cardIndex, head.cardFd)
  }
  if (sources.size === 0) {
    const fd = backend?.drmFd
    if (Number.isInteger(fd) && fd >= 0) sources.set(primary_head(backend)?.cardIndex ?? 0, fd)
  }
  return [...sources.entries()].sort((left, right) => left[0] - right[0])
}

export const route_drm_event = (state, event, options = {}) => {
  if (event === null || event === undefined) return false
  const backend = state.backend
  if (backend === null || backend === undefined) return false
  if (event.type === DRM_EVENT_FLIP_COMPLETE) {
    const head = head_for_crtc(backend, event.cardIndex ?? 0, event.crtcId ?? 0)
    if (head === null) return false
    complete_head_flip(state, head, event)
    return true
  }
  if (event.type === DRM_EVENT_HOTPLUG) {
    const now = typeof options.now === 'function' ? options.now() : Date.now()
    const cardIndex = event.cardIndex ?? 0
    if (backend.drms instanceof Map && backend.drms.size > 0 && !backend.drms.has(cardIndex)) return false
    const entry = { cardIndex, at: now }
    const events = Array.isArray(backend.hotplugEvents) ? backend.hotplugEvents : []
    events.push(entry)
    if (events.length > HOTPLUG_EVENT_LIMIT) events.splice(0, events.length - HOTPLUG_EVENT_LIMIT)
    backend.hotplugEvents = events
    backend.hotplug = entry
    backend.hotplugPending = true
    schedule_hotplug(backend, cardIndex, now)
    state.randrRescanAt = 0
    options.onHotplug?.(state, event)
    return true
  }
  return false
}

export const drain_drm = async (state, options = {}) => {
  const backend = state.backend
  if (backend === null || backend === undefined) return []
  const read = options.read ?? backend.readDrmEvents ?? default_drain_ops.read_events
  const events = []
  for (const [cardIndex, fd] of card_sources(backend)) {
    const got = await Promise.resolve().then(() => read(fd, cardIndex)).catch(the_error)
    if (got instanceof Error || !Array.isArray(got)) continue
    for (const event of got) {
      events.push(event.cardIndex === undefined ? { ...event, cardIndex } : event)
    }
  }
  for (const event of events) route_drm_event(state, event, options)
  return events
}

// activation — xdg_activation_v1 tokens and focus/raise mapping. A token is
// validated by string, consumed once, then mapped onto the target surface's X
// window: _NET_ACTIVE_WINDOW for a window manager, raise + X focus otherwise.

import { env } from 'rt:io'
import { has_redirect } from 'rt:x11/server/core/helpers.js'
import { raise_window, root_window } from 'rt:x11/server/windows.js'
import { request_activate } from './ewmh.js'
import { EVENT_TYPES } from './events.js'

const DEFAULT_TTL_MS = 120000

export const activation_token = (id) => `dominux-activate-${id}`

const surface_of = (state, id) =>
  state.waylandSurfaces instanceof Map ? state.waylandSurfaces.get(id) ?? null : null

const window_of = (state, entry) => {
  if (entry === null || entry === undefined || entry.window === null || entry.window === undefined) return null
  if (typeof entry.window === 'object') {
    if (typeof entry.window.id !== 'number') return entry.window
    return state.resources?.get?.(entry.window.id) ?? entry.window
  }
  return state.resources?.get?.(entry.window) ?? null
}

const focus_window = (state, window) => {
  if (typeof state.hooks?.input?.set_focus === 'function') {
    state.hooks.input.set_focus(state, window.id, 0)
    return true
  }
  if (typeof state.waylandSeat?.focus_window === 'function') {
    state.waylandSeat.focus_window(state, window)
    return true
  }
  return false
}

const activate_window = (state, window) => {
  const root = root_window(state)
  if (root !== null && root !== undefined && has_redirect(state, root)) {
    return request_activate(state, window)
  }
  raise_window(state, window)
  return focus_window(state, window) ? 1 : 0
}

export const create_activation_bridge = (state, host, options = {}) => {
  const tokens = new Map()
  const usedEnv = new Set()
  const now = options.now ?? (() => Date.now())
  const ttl = Number.isFinite(options.ttl) ? options.ttl : DEFAULT_TTL_MS
  const env_token = options.env_token ?? (() => env('XDG_ACTIVATION_TOKEN'))

  const store_token = (event) => {
    const token = activation_token(event.a)
    tokens.set(token, {
      token,
      id: event.a,
      serial: event.b,
      surface: event.c,
      seat: event.d,
      appId: event.text ?? '',
      createdAt: now(),
    })
    return token
  }

  const valid_record = (token, at) => {
    const record = tokens.get(token)
    if (record === undefined) {
      if (env_token() !== token || usedEnv.has(token)) return null
      usedEnv.add(token)
      return { token, env: true }
    }
    if (ttl > 0 && at - record.createdAt > ttl) {
      tokens.delete(token)
      return null
    }
    tokens.delete(token)
    return record
  }

  const activate = (event) => {
    const token = event.text ?? ''
    const record = valid_record(token, now())
    if (record === null) return null
    const entry = surface_of(state, event.a)
    const window = window_of(state, entry)
    if (window === null) return null
    if (typeof options.on_activate === 'function') options.on_activate(state, { record, entry, window })
    return activate_window(state, window)
  }

  const handle = (event) => {
    if (event.type === EVENT_TYPES.ACTIVATION_TOKEN) return store_token(event)
    if (event.type === EVENT_TYPES.ACTIVATE) return activate(event)
    return null
  }

  return { handle, tokens, activate_window }
}

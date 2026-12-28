// service-channel — per-connection bookkeeping and wire helpers for the bar's
// service-mode TrayBackend.

import { create_ipc_client } from './ipc/socket.js'

export const DEFAULT_RETRY_MS = 500
export const MAX_RETRY_MS = 30_000
export const REQUEST_TIMEOUT_MS = 2000

const text_of = (value) => String(value ?? '').trim()

export const empty_notify_state = () => ({ summary: null, centreOpen: false, seq: 0 })

export const create_channel = (service, path, options) => ({
  service,
  path,
  client: create_ipc_client({
    path,
    ops: options.ops,
    connect: options.connect
      ? (target) => options.connect(target, service)
      : undefined,
  }),
  connected: false,
  generation: 0,
  remote_generation: 0,
  failures: 0,
  next_attempt: 0,
  last_error: null,
  items: [],
  notify_state: empty_notify_state(),
  menus: new Map(),
  menu_revisions: new Map(),
  dirty: new Set(),
  open_key: null,
  menu: null,
})

export const delay_of = (channel, options) => {
  const retry = Number.isFinite(options.retry_ms) ? Math.max(1, options.retry_ms) : DEFAULT_RETRY_MS
  const cap = Number.isFinite(options.max_retry_ms) ? Math.max(retry, options.max_retry_ms) : MAX_RETRY_MS
  return Math.min(cap, retry * 2 ** Math.min(channel.failures, 10))
}

export const reset_channel_state = (channel) => {
  channel.items = []
  channel.notify_state = empty_notify_state()
  channel.menus.clear()
  channel.menu_revisions.clear()
  channel.dirty.clear()
  channel.open_key = null
  channel.menu = null
}

export const hello_of = (context) =>
  Object.freeze({
    v: 1,
    type: 'hello',
    role: 'bar',
    output: context.output ?? null,
    panel: context.panel ?? null,
    scaleMilli: context.scaleMilli ?? 1000,
    theme: context.theme ?? {},
    iconSize: context.iconSize ?? 22,
  })

export const store_icon = (icons, header, payload) => {
  if (header === null || typeof header !== 'object') return
  const hash = text_of(header.hash)
  const width = Math.trunc(Number(header.width))
  const height = Math.trunc(Number(header.height))
  if (hash === '' || !(width > 0) || !(height > 0)) return
  if (!(payload instanceof Uint8Array) || payload.length < width * height * 4) return
  icons.set(hash, Object.freeze({
    width,
    height,
    rgba: new Uint8Array(payload.subarray(0, width * height * 4)),
  }))
}

// manager-ops — share policy, open/move view operations and the list/status
// records served over the control socket.

import { is_window_id, make_window_id } from './source.js'
import { format_host_port, mesh_bind_policy, parse_host_port } from './bind.js'

const the_error = (error) => error
const fail = (errors) => ({ ok: false, errors: Array.isArray(errors) ? errors : [String(errors)] })

const resolve_local_window = async (state, ref, helpers) => {
  if (typeof ref !== 'string' || ref.trim() === '') return new Error('window is required')
  const value = ref.trim()
  const listed = await helpers.list_source(state.source, {})
  const lower = value.toLowerCase()
  const found = listed.find((meta) =>
    meta.window === value || meta.window.endsWith(`/${value}`) || meta.window.toLowerCase().endsWith(`/${lower}`))
  if (found !== undefined) return { ok: true, window: found.window, meta: found }
  if (is_window_id(value)) {
    const meta = await helpers.get_meta(state.source, value, {})
    return meta === null ? new Error(`window not found: ${value}`) : { ok: true, window: value, meta }
  }
  if (/^0x[0-9a-fA-F]+$/.test(value)) {
    const window = make_window_id(state.id, state.display, value)
    const meta = await helpers.get_meta(state.source, window, {})
    return meta === null ? new Error(`window not found: ${value}`) : { ok: true, window, meta }
  }
  return new Error(`window not found: ${value}`)
}

const normalize_share_peers = (state, raw) => {
  if (raw === undefined || raw === null) return null
  const list = typeof raw === 'string' ? raw.split(',').map((item) => item.trim()).filter((item) => item !== '') : raw
  if (!Array.isArray(list)) return new Error('peers must be a list of peer names')
  if (list.length === 0) return new Error('peers must not be empty')
  const names = []
  for (const item of list) {
    if (typeof item !== 'string' || item.trim() === '') return new Error('peer names must be non-empty strings')
    if (!Object.hasOwn(state.config.peers, item.trim())) return new Error(`unknown peer ${item.trim()}`)
    if (!names.includes(item.trim())) names.push(item.trim())
  }
  return names
}

const broadcast_share = (state, action, window, meta, helpers) => {
  if (meta === null || meta === undefined) return
  for (const session of state.all_sessions) {
    if (session.phase !== 'ready') continue
    if (action !== 'remove' && !helpers.share_allows(window, session.peer.id)) continue
    session.send_window_update(action, meta)
  }
}

const share = async (state, request = {}, helpers) => {
  const resolved = await resolve_local_window(state, request.window, helpers)
  if (resolved instanceof Error) return fail([resolved.message])
  const peers = normalize_share_peers(state, request.peers)
  if (peers instanceof Error) return fail([peers.message])
  const window = resolved.window
  const existed = state.shares.has(window)
  state.shares.set(window, { window, peers: peers === null ? null : new Set(peers), meta: resolved.meta, at: Date.now() })
  broadcast_share(state, existed ? 'update' : 'add', window, resolved.meta, helpers)
  helpers.log_event('share', { window, peers: peers ?? 'all' })
  helpers.emit('share', { window, peers })
  return { ok: true, window, peers: peers === null ? null : [...peers], meta: resolved.meta }
}

const find_share = (state, ref) => {
  if (typeof ref !== 'string' || ref.trim() === '') return null
  const value = ref.trim()
  if (state.shares.has(value)) return state.shares.get(value)
  const lower = value.toLowerCase()
  for (const entry of state.shares.values()) {
    if (entry.window.endsWith(`/${value}`) || entry.window.toLowerCase().endsWith(`/${lower}`)) return entry
  }
  return null
}

const unshare = async (state, request = {}, helpers) => {
  const entry = find_share(state, request.window)
  if (entry === null) return fail([`window not shared: ${request.window}`])
  state.shares.delete(entry.window)
  broadcast_share(state, 'remove', entry.window, entry.meta, helpers)
  helpers.log_event('unshare', { window: entry.window })
  helpers.emit('unshare', { window: entry.window })
  return { ok: true, window: entry.window }
}

const find_remote_meta = (session, window) =>
  session.remote_windows.find((item) => item.window === window) ?? null

const wait_remote_meta = (session, window, timeout_ms) => {
  const immediate = find_remote_meta(session, window)
  if (immediate !== null) return Promise.resolve(immediate)
  if (typeof session.on !== 'function') return Promise.resolve(null)
  return new Promise((resolve) => {
    let timer = null
    const offs = []
    const finish = (meta) => {
      if (timer !== null) clearTimeout(timer)
      for (const off of offs) off()
      resolve(meta)
    }
    timer = setTimeout(() => finish(find_remote_meta(session, window)), timeout_ms)
    for (const event of ['window_list', 'window']) {
      offs.push(session.on(event, () => {
        const meta = find_remote_meta(session, window)
        if (meta !== null) finish(meta)
      }))
    }
  })
}

const open = async (state, request = {}, helpers) => {
  if (typeof request.window !== 'string' || !is_window_id(request.window)) {
    return fail(['window must be a host/display/0xid window id'])
  }
  if (typeof request.peer !== 'string' || request.peer === '') return fail(['peer is required'])
  const session = await helpers.ensure_peer(request.peer)
  if (session instanceof Error) return fail([session.message])
  const existing = state.views.get(request.window)
  if (existing !== undefined) {
    if (existing.peer === session.peer.id) return { ok: true, peer: existing.peer, window: request.window, existing: true }
    return fail([`window ${request.window} is already open on ${existing.peer}`])
  }
  const meta = await wait_remote_meta(session, request.window, state.connect_timeout_ms ?? 1000)
  const opened = await Promise.resolve(state.proxy.open({ window: request.window, meta, peer: session.peer.id })).catch(the_error)
  if (opened instanceof Error || !opened || opened.ok === false) {
    return fail(opened?.errors ?? opened?.message ?? ['proxy open failed'])
  }
  const subscribed = session.subscribe(request.window, { mode: 'mirror', clipboard: request.clipboard === true })
  if (!subscribed.ok) {
    await Promise.resolve(state.proxy.close({ window: request.window })).catch(the_error)
    return fail(subscribed.errors ?? ['subscribe failed'])
  }
  state.views.set(request.window, {
    window: request.window, peer: session.peer.id, session, clipboard: request.clipboard === true,
  })
  helpers.log_event('open', { window: request.window, peer: session.peer.id })
  helpers.emit('open', { window: request.window, peer: session.peer.id })
  return { ok: true, peer: session.peer.id, window: request.window, meta }
}

const move = async (state, request = {}, helpers) => {
  if (typeof request.window !== 'string' || request.window === '') return fail(['window is required'])
  if (typeof request.to !== 'string' || request.to === '') return fail(['to peer is required'])
  const view = state.views.get(request.window)
  if (view === undefined) return fail([`window not open: ${request.window}`])
  if (view.peer === request.to) return { ok: true, window: request.window, peer: view.peer, moved: false }
  const target = await helpers.ensure_peer(request.to)
  if (target instanceof Error) return fail([target.message])
  if (target.peer.id === view.peer) return { ok: true, window: request.window, peer: view.peer, moved: false }
  view.session.unsubscribe(request.window)
  await Promise.resolve(state.proxy.close({ window: request.window })).catch(the_error)
  state.views.delete(request.window)
  const opened = await open(state, {
    peer: request.to, window: request.window, clipboard: view.clipboard === true,
  }, helpers)
  if (!opened.ok) return opened
  helpers.log_event('move', { window: request.window, from: view.peer, to: request.to })
  helpers.emit('move', { window: request.window, from: view.peer, to: request.to })
  return { ok: true, window: request.window, from: view.peer, to: request.to }
}

const peer_row = (name, config, session) => {
  const snap = session?.snapshot?.() ?? null
  return {
    id: name,
    address: config?.address ?? null,
    configured: config !== null && config !== undefined,
    connected: session?.phase === 'ready',
    phase: snap?.phase ?? 'idle',
    role: snap?.role ?? null,
    allow_input: config?.allow_input ?? snap?.peer?.allow_input ?? false,
    allow_clipboard: config?.allow_clipboard ?? snap?.peer?.allow_clipboard ?? false,
    subscriptions: snap?.peer?.subscriptions ?? [],
  }
}

const peers_list = (state) => {
  const rows = new Map()
  for (const [name, config] of Object.entries(state.config.peers)) {
    const session = state.sessions.get(name)
    rows.set(name, peer_row(name, config, session))
  }
  for (const [id, session] of state.sessions) {
    if (!rows.has(id)) rows.set(id, peer_row(id, null, session))
  }
  return [...rows.values()]
}

const list = async (state, helpers) => {
  const raw = await helpers.list_source(state.source, {})
  const windows = raw.map((meta) => {
    const entry = state.shares.get(meta.window)
    return { ...meta, shared: entry !== undefined, share_peers: entry === undefined ? [] : entry.peers === null ? null : [...entry.peers] }
  })
  return {
    node: state.id,
    windows,
    shares: [...state.shares.values()].map((entry) => ({ window: entry.window, peers: entry.peers === null ? null : [...entry.peers] })),
    peers: peers_list(state),
    views: [...state.views.values()].map((view) => ({ window: view.window, peer: view.peer })),
  }
}

const mdns_status = (state) => {
  if (state.mdns === null) {
    return {
      enabled: state.mdns_enabled === true,
      running: false,
      peers: 0,
      discovered: [],
      ...(state.mdns_error === null ? {} : { error: state.mdns_error }),
    }
  }
  const status = typeof state.mdns.status === 'function' ? state.mdns.status() : { enabled: true, running: true }
  return state.mdns_error === null ? status : { ...status, error: state.mdns_error }
}

const listen_address = (state) => {
  if (state.address !== null) return state.address
  if (state.config.bind_host === undefined) return state.config.listen
  const parsed = parse_host_port(state.config.listen)
  return format_host_port(state.config.bind_host, parsed?.port ?? 7444)
}

const listen_policy = (state) => {
  if (state.options.listen === false) return mesh_bind_policy({ listen_enabled: false })
  return mesh_bind_policy({ listen: listen_address(state) })
}

const status = (state) => ({
  service: 'mesh',
  node: state.id,
  listen: listen_address(state),
  bound: state.listener !== null,
  policy: listen_policy(state),
  displays: [...state.config.displays],
  ready_peers: [...state.sessions.keys()].sort(),
  sessions: state.all_sessions.size,
  shares: state.shares.size,
  views: state.views.size,
  mdns: mdns_status(state),
  started_at: state.started_at,
  uptime_ms: Date.now() - state.started_at,
  stopped: state.stopped,
})

export const create_operations = (state, helpers) => ({
  share: (request) => share(state, request, helpers),
  unshare: (request) => unshare(state, request, helpers),
  open: (request) => open(state, request, helpers),
  move: (request) => move(state, request, helpers),
  list: () => list(state, helpers),
  status: () => status(state),
})

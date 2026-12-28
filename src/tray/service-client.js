// service-client — the bar's TrayBackend over the sni and notify control
// sockets. Both connections reconnect independently; each successful connect
// bumps the generation and drops stale state so a restarted service cannot
// leave old icons or menus on a bar.

import { EMPTY_NOTIFY } from './records.js'
import { service_control_path } from './ipc/paths.js'
import {
  REQUEST_TIMEOUT_MS,
  create_channel,
  delay_of,
  hello_of,
  reset_channel_state,
  store_icon,
} from './service-channel.js'

const the_error = (error) => error
const noop = () => {}
const text_of = (value) => String(value ?? '').trim()
const frozen_items = (items) => Object.freeze(items.map((item) => Object.freeze({ ...item })))

const empty_state = (generation) => Object.freeze({
  seq: 0,
  generation,
  items: Object.freeze([]),
  notify: EMPTY_NOTIFY,
  dock: null,
})

export const create_service_backend = (options = {}) => {
  const read_now = typeof options.now === 'function' ? options.now : Date.now
  const sni_path = text_of(options.sni_path ?? options.sniPath ?? options.sniControl) ||
    service_control_path('sni', options.env)
  const notify_path = text_of(options.notify_path ?? options.notifyPath ?? options.notifyControl) ||
    service_control_path('notify', options.env)
  const channels = {
    sni: create_channel('sni', sni_path, options),
    notify: create_channel('notify', notify_path, options),
  }
  const icons = new Map()
  let context = Object.freeze({
    output: options.output ?? null,
    panel: options.panel ?? null,
    scaleMilli: options.scaleMilli ?? 1000,
    theme: options.theme ?? {},
    iconSize: options.iconSize ?? 22,
    dockRect: null,
  })
  let generation = 1
  let seq = 0
  let last_key = null
  let closed = false
  let starting = null

  const handle_menu = (channel, message) => {
    const key = String(message.key ?? channel.open_key ?? '')
    const model = message.model ?? null
    if (model === null) return
    channel.menus.set(key, model)
    channel.menu_revisions.set(key, message.revision ?? null)
    channel.dirty.add(key)
    if (channel.open_key === null || channel.open_key === key) {
      channel.open_key = key
      channel.menu = model
      channel.dirty.delete(key)
    }
  }

  const handle_frame = (channel, frame) => {
    if (frame.kind === 'binary') {
      if (frame.header?.type === 'icon') store_icon(icons, frame.header, frame.payload)
      return
    }
    const message = frame.message
    if (message.type === 'welcome') {
      channel.remote_generation = Math.trunc(Number(message.generation) || 0)
      return
    }
    if (message.type === 'state' && channel.service === 'sni') {
      channel.items = Array.isArray(message.items) ? frozen_items(message.items) : []
      return
    }
    if (message.type === 'notify_state' && channel.service === 'notify') {
      channel.notify_state = {
        summary: message.summary ?? null,
        centreOpen: message.centreOpen === true,
        seq: message.seq ?? 0,
      }
      return
    }
    if (message.type === 'menu' && channel.service === 'sni') {
      handle_menu(channel, message)
      return
    }
    if (message.type === 'menu_updated' && channel.service === 'sni') {
      const key = String(message.key ?? '')
      if (key !== '') {
        channel.dirty.add(key)
        if (message.revision !== undefined) channel.menu_revisions.set(key, message.revision)
      }
    }
  }

  const notify_state = () => channels.notify.notify_state

  const state_of = () => {
    const items = channels.sni.items
    const current = channels.notify.notify_state
    const notify = current.summary === null
      ? EMPTY_NOTIFY
      : Object.freeze({
        count: Math.max(0, Math.trunc(Number(current.summary.count ?? 0) || 0)),
        unread: Math.max(0, Math.trunc(Number(current.summary.unread ?? 0) || 0)),
        seq: current.summary.seq ?? 0,
        latest: current.summary.latest ?? null,
        centreOpen: current.centreOpen === true,
      })
    return { items, notify }
  }

  const snapshot = () => {
    if (closed) return empty_state(generation)
    if (last_key === null && !channels.sni.connected && !channels.notify.connected) return empty_state(generation)
    const { items, notify } = state_of()
    const key = JSON.stringify([generation, items, notify])
    if (key !== last_key) {
      last_key = key
      seq += 1
    }
    return Object.freeze({
      seq,
      generation,
      items: Object.freeze(items),
      notify,
      dock: null,
    })
  }

  const fail_channel = (channel, error) => {
    const message = error instanceof Error ? error : new Error(String(error ?? 'tray service unavailable'))
    channel.connected = false
    channel.last_error = message
    channel.next_attempt = read_now() + delay_of(channel, options)
    channel.failures += 1
    if (channel.service === 'sni') icons.clear()
    reset_channel_state(channel)
    return message
  }

  const open_channel = async (channel, force_hello = false) => {
    if (closed) return new Error('tray: backend is closed')
    if (channel.connected) {
      if (!force_hello) return null
      const sent = await channel.client.send(hello_of(context)).catch(the_error)
      return sent instanceof Error ? sent : null
    }
    if (read_now() < channel.next_attempt) {
      return channel.last_error ?? new Error(`tray: ${channel.service} service unavailable`)
    }
    if (channel.path === '') {
      return fail_channel(channel, new Error(`tray: ${channel.service} control socket is not configured`))
    }
    const opened = await channel.client.open().catch(the_error)
    if (opened instanceof Error) return fail_channel(channel, opened)
    channel.connected = true
    channel.failures = 0
    channel.next_attempt = 0
    channel.last_error = null
    channel.generation += 1
    if (channel.generation > 1) generation += 1
    if (channel.service === 'sni') icons.clear()
    reset_channel_state(channel)
    const hello = await channel.client.send(hello_of(context)).catch(the_error)
    if (hello instanceof Error) return fail_channel(channel, hello)
    return null
  }

  const begin = async () => {
    if (starting !== null) return starting
    starting = Promise.all([open_channel(channels.sni), open_channel(channels.notify)])
      .then((results) => results.some((result) => !(result instanceof Error)))
      .catch(the_error)
    return starting
  }

  const poll_channel = async (channel) => {
    if (closed) return false
    if (!channel.connected) {
      const opened = await open_channel(channel)
      if (opened instanceof Error) return false
    }
    const drained = await channel.client.poll((frame) => handle_frame(channel, frame)).catch(the_error)
    if (drained instanceof Error) {
      fail_channel(channel, drained)
      return false
    }
    if (drained.error instanceof Error) {
      fail_channel(channel, drained.error)
      return false
    }
    if (drained.eof) {
      fail_channel(channel, new Error(`tray: ${channel.service} service closed the connection`))
      return false
    }
    return channel.connected
  }

  const poll = async () => {
    if (closed) return false
    if (starting !== null) await starting.catch(noop)
    if (sni_path === '' && notify_path === '' && !channels.sni.connected && !channels.notify.connected) return false
    const [sni_live, notify_live] = await Promise.all([
      poll_channel(channels.sni),
      poll_channel(channels.notify),
    ])
    return sni_live || notify_live
  }

  const request_on = async (channel, message) => {
    if (closed) return new Error('tray: backend is closed')
    if (!channel.connected) {
      const opened = await open_channel(channel)
      if (opened instanceof Error) return opened
    }
    const reply = await channel.client.request(
      { ...message, v: 1 },
      {
        timeout_ms: REQUEST_TIMEOUT_MS,
        on_frame: (frame) => handle_frame(channel, frame),
      },
    ).catch(the_error)
    if (reply instanceof Error) {
      if (reply.message.includes('timed out') || reply.message.includes('closed')) fail_channel(channel, reply)
      return reply
    }
    return reply
  }

  const menu_open = async (key) => {
    const reply = await request_on(channels.sni, { type: 'menu_open', key: String(key) })
    if (reply instanceof Error) return reply
    if (reply.menu !== undefined && reply.menu !== null) {
      channels.sni.open_key = String(key)
      channels.sni.menu = reply.menu
      channels.sni.menus.set(String(key), reply.menu)
      channels.sni.dirty.delete(String(key))
    }
    return channels.sni.menu
  }

  const menu_action = async (message) => {
    const key = String(message.key ?? channels.sni.open_key ?? '')
    const reply = await request_on(channels.sni, {
      type: 'menu_action',
      key,
      action: String(message.action ?? ''),
      fields: message.fields ?? null,
      menuSeq: message.menuSeq ?? null,
    })
    if (reply instanceof Error) return reply
    if (reply.menu !== undefined && reply.menu !== null) {
      channels.sni.menus.set(key, reply.menu)
      channels.sni.menu = reply.menu
      channels.sni.dirty.delete(key)
    }
    return reply.result === undefined ? true : reply.result
  }

  const command = async (message = {}) => {
    const type = String(message.type ?? '')
    if (type === 'menu_open') return menu_open(message.key)
    if (type === 'menu_close') {
      const key = String(message.key ?? channels.sni.open_key ?? '')
      channels.sni.open_key = null
      channels.sni.menu = null
      channels.sni.dirty.delete(key)
      if (channels.sni.connected) {
        const reply = await request_on(channels.sni, { type: 'menu_close', key })
        if (reply instanceof Error) return reply
      }
      return true
    }
    if (type === 'menu_action') return menu_action(message)
    if (type === 'menu_about_to_show') {
      const key = String(message.key ?? channels.sni.open_key ?? '')
      const reply = await request_on(channels.sni, {
        type: 'menu_about_to_show',
        key,
        nodeId: Math.trunc(Number(message.nodeId ?? 0) || 0),
      })
      if (reply instanceof Error) return reply
      if (reply.menu !== undefined && reply.menu !== null) {
        channels.sni.menus.set(key, reply.menu)
        channels.sni.menu = reply.menu
        channels.sni.dirty.delete(key)
      }
      return reply.result === undefined ? true : reply.result
    }
    if (type === 'notify_click') {
      const reply = await request_on(channels.notify, {
        type: 'notify_click',
        rootX: Math.trunc(Number(message.rootX ?? 0) || 0),
        rootY: Math.trunc(Number(message.rootY ?? 0) || 0),
        output: message.output ?? context.output ?? null,
      })
      return reply instanceof Error ? reply : (reply.result === undefined ? true : reply.result)
    }
    if (type === 'centre_show' || type === 'centre_hide' || type === 'centre_toggle' || type === 'mark_seen') {
      const reply = await request_on(channels.notify, {
        type,
        output: message.output ?? context.output ?? null,
        scaleMilli: message.scaleMilli ?? context.scaleMilli,
      })
      return reply instanceof Error ? reply : (reply.result === undefined ? true : reply.result)
    }
    if (type === 'dismiss_all' || type === 'close_all') {
      const reply = await request_on(channels.notify, { type: 'dismiss_all' })
      return reply instanceof Error ? reply : (reply.result === undefined ? true : reply.result)
    }
    if (type === 'action' || type === 'centre_action') {
      const reply = await request_on(channels.notify, {
        type: 'centre_action',
        action: String(message.action ?? ''),
        fields: message.fields ?? null,
      })
      return reply instanceof Error ? reply : (reply.result === undefined ? true : reply.result)
    }
    if (type === 'icon_activate' || type === 'icon_secondary' || type === 'icon_context') {
      const reply = await request_on(channels.sni, {
        type,
        key: String(message.key ?? ''),
        rootX: Math.trunc(Number(message.rootX ?? 0) || 0),
        rootY: Math.trunc(Number(message.rootY ?? 0) || 0),
      })
      return reply instanceof Error ? reply : (reply.result === undefined ? true : reply.result)
    }
    if (type === 'icon_scroll') {
      const reply = await request_on(channels.sni, {
        type: 'icon_scroll',
        key: String(message.key ?? ''),
        delta: Math.trunc(Number(message.delta ?? 0) || 0),
        orientation: String(message.orientation ?? 'vertical'),
      })
      return reply instanceof Error ? reply : (reply.result === undefined ? true : reply.result)
    }
    return new Error(`tray: unknown command ${type}`)
  }

  const set_context = (next = {}) => {
    context = Object.freeze({ ...context, ...next })
    if (closed) return false
    let sent = false
    for (const channel of Object.values(channels)) {
      if (!channel.connected) continue
      sent = true
      channel.client.send({ ...hello_of(context), type: 'context' }).catch(noop)
    }
    return sent
  }

  const close = async () => {
    if (closed) return true
    closed = true
    for (const channel of Object.values(channels)) {
      channel.connected = false
      await channel.client.close().catch(noop)
    }
    return true
  }

  return {
    mode: 'service',
    get status() {
      if (closed) return 'disconnected'
      return channels.sni.connected || channels.notify.connected ? 'service' : 'disconnected'
    },
    get ready() {
      return begin()
    },
    get generation() {
      return generation
    },
    channels: () => Object.freeze({
      sni: Object.freeze({ path: sni_path, connected: channels.sni.connected, generation: channels.sni.generation }),
      notify: Object.freeze({ path: notify_path, connected: channels.notify.connected, generation: channels.notify.generation }),
    }),
    start: begin,
    state: snapshot,
    menus: () => channels.sni.menu,
    menu_key: () => channels.sni.open_key,
    menu_dirty: (key) => channels.sni.dirty.has(String(key)),
    menu_revisions: () => new Map(channels.sni.menu_revisions),
    menu_for: (key) => menu_open(key),
    select: (key, action) => menu_action({ key, action }),
    menu_about_to_show: (key, nodeId) => command({ type: 'menu_about_to_show', key, nodeId }),
    record: (key) => channels.sni.items.find((item) => item.key === String(key)) ?? null,
    items: () => channels.sni.items,
    icon: (hash) => icons.get(String(hash)) ?? null,
    icons: () => new Map(icons),
    notify_state,
    poll,
    command,
    set_context,
    context: () => context,
    close,
  }
}

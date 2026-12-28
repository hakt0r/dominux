import { noop, the_error } from '../async.js'
import { EMPTY_NOTIFY, empty_state, notify_from_summary } from './records.js'
import { service_control_path } from './ipc/paths.js'
import {
  create_channel,
  delay_of,
  hello_of,
  REQUEST_TIMEOUT_MS,
  reset_channel_state,
  store_icon,
} from './service-channel.js'
import { text_of } from './value.js'
const frozen_items = (items) => Object.freeze(items.map((item) => Object.freeze({ ...item })))

const int_of = (value) => Math.trunc(Number(value ?? 0) || 0)
const result_of = (reply) => reply instanceof Error ? reply : reply.result === undefined ? true : reply.result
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
  const set_menu = (channel, key, model, revision = undefined) => {
    channel.menus.set(key, model)
    if (revision !== undefined) channel.menu_revisions.set(key, revision)
    channel.menu = model
    channel.dirty.delete(key)
  }
  const handle_menu = (channel, message) => {
    const key = String(message.key ?? channel.open_key ?? '')
    if (message.model === null || message.model === undefined) return
    channel.menus.set(key, message.model)
    channel.menu_revisions.set(key, message.revision ?? null)
    channel.dirty.add(key)
    if (channel.open_key === null || channel.open_key === key) {
      channel.open_key = key
      channel.menu = message.model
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
      channel.remote_generation = int_of(message.generation)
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
    const current = channels.notify.notify_state
    const notify = current.summary === null
      ? EMPTY_NOTIFY
      : notify_from_summary(current.summary, current.centreOpen === true)
    return { items: channels.sni.items, notify }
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
    return Object.freeze({ seq, generation, items: Object.freeze(items), notify, dock: null })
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
    return hello instanceof Error ? fail_channel(channel, hello) : null
  }
  const begin = async () => {
    if (starting !== null) return starting
    starting = Promise.all([open_channel(channels.sni), open_channel(channels.notify)])
      .then((results) => results.some((result) => !(result instanceof Error))).catch(the_error)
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
    const [sni_live, notify_live] = await Promise.all([poll_channel(channels.sni), poll_channel(channels.notify)])
    return sni_live || notify_live
  }
  const request_on = async (channel, message) => {
    if (closed) return new Error('tray: backend is closed')
    if (!channel.connected) {
      const opened = await open_channel(channel)
      if (opened instanceof Error) return opened
    }
    const reply = await channel.client.request({ ...message, v: 1 }, {
      timeout_ms: REQUEST_TIMEOUT_MS,
      on_frame: (frame) => handle_frame(channel, frame),
    }).catch(the_error)
    if (reply instanceof Error) {
      if (reply.message.includes('timed out') || reply.message.includes('closed')) fail_channel(channel, reply)
    }
    return reply
  }
  const menu_open = async (key) => {
    const reply = await request_on(channels.sni, { type: 'menu_open', key: String(key) })
    if (reply instanceof Error) return reply
    if (reply.menu !== undefined && reply.menu !== null) {
      channels.sni.open_key = String(key)
      set_menu(channels.sni, String(key), reply.menu)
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
    if (reply.menu !== undefined && reply.menu !== null) set_menu(channels.sni, key, reply.menu)
    return result_of(reply)
  }
  const command = async (message = {}) => {
    const type = String(message.type ?? '')
    const sni = channels.sni
    const key = String(message.key ?? sni.open_key ?? '')
    if (type === 'menu_open') return menu_open(message.key)
    if (type === 'menu_close') {
      sni.open_key = null
      sni.menu = null
      sni.dirty.delete(key)
      if (sni.connected) {
        const reply = await request_on(sni, { type: 'menu_close', key })
        if (reply instanceof Error) return reply
      }
      return true
    }
    if (type === 'menu_action') return menu_action(message)
    if (type === 'menu_about_to_show') {
      const reply = await request_on(sni, { type: 'menu_about_to_show', key, nodeId: int_of(message.nodeId) })
      if (reply instanceof Error) return reply
      if (reply.menu !== undefined && reply.menu !== null) set_menu(sni, key, reply.menu)
      return result_of(reply)
    }
    if (type === 'notify_click') {
      return result_of(
        await request_on(channels.notify, {
          type: 'notify_click',
          rootX: int_of(message.rootX),
          rootY: int_of(message.rootY),
          output: message.output ?? context.output ?? null,
        }),
      )
    }
    if (type === 'centre_show' || type === 'centre_hide' || type === 'centre_toggle' || type === 'mark_seen') {
      return result_of(
        await request_on(channels.notify, {
          type,
          output: message.output ?? context.output ?? null,
          scaleMilli: message.scaleMilli ?? context.scaleMilli,
        }),
      )
    }
    if (type === 'dismiss_all' || type === 'close_all') {
      return result_of(await request_on(channels.notify, { type: 'dismiss_all' }))
    }
    if (type === 'action' || type === 'centre_action') {
      return result_of(
        await request_on(channels.notify, {
          type: 'centre_action',
          action: String(message.action ?? ''),
          fields: message.fields ?? null,
        }),
      )
    }
    if (type === 'icon_activate' || type === 'icon_secondary' || type === 'icon_context') {
      return result_of(
        await request_on(sni, {
          type,
          key: String(message.key ?? ''),
          rootX: int_of(message.rootX),
          rootY: int_of(message.rootY),
        }),
      )
    }
    if (type === 'icon_scroll') {
      return result_of(
        await request_on(sni, {
          type: 'icon_scroll',
          key: String(message.key ?? ''),
          delta: int_of(message.delta),
          orientation: String(message.orientation ?? 'vertical'),
        }),
      )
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
    channels: () =>
      Object.freeze({
        sni: Object.freeze({ path: sni_path, connected: channels.sni.connected, generation: channels.sni.generation }),
        notify: Object.freeze({
          path: notify_path,
          connected: channels.notify.connected,
          generation: channels.notify.generation,
        }),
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

import { timeSignal } from 'rt:os'
import { effect } from 'rt:signals'
import { attempt, noop, the_error } from '../async.js'
import { fail } from './result.js'
import { PROTOCOL_VERSION } from './protocol.js'
import { create_emitter } from './events.js'
import {
  CLASS_IN,
  decode_dns_message,
  DEFAULT_TTL,
  DNS_FLAGS,
  DNS_TYPE,
  encode_dns_message,
  ipv4_bytes,
  MAX_LABEL,
  MDNS_ADDRESS,
  MDNS_PORT,
  MESH_SERVICE_TYPE,
} from './mdns-wire.js'
export {
  decode_dns_message,
  decode_name,
  decode_txt_entries,
  DEFAULT_TTL,
  DNS_FLAGS,
  DNS_TYPE,
  encode_dns_message,
  encode_name,
  encode_txt_entries,
  MDNS_ADDRESS,
  MDNS_PORT,
  MESH_SERVICE_TYPE,
} from './mdns-wire.js'
export const sanitize_host_label = (id) => {
  const clean = String(id ?? '').trim().replace(/[^A-Za-z0-9_-]/g, '-').replace(/^-+|-+$/g, '')
  return clean === '' ? 'dominux' : clean.slice(0, MAX_LABEL)
}
export const instance_name = (id, service_type = MESH_SERVICE_TYPE) => `${id}.${service_type}`
export const host_target = (id) => `${sanitize_host_label(id)}.local`
export const txt_entries_for = ({ id, displays = [], proto = PROTOCOL_VERSION } = {}) => {
  const entries = [`id=${id}`, `proto=${proto}`]
  if (Array.isArray(displays) && displays.length > 0) entries.push(`displays=${displays.join(',')}`)
  return entries
}
export const parse_txt_entries = (entries = []) => {
  const out = {}
  for (const entry of Array.isArray(entries) ? entries : []) {
    const cut = String(entry).indexOf('=')
    if (cut <= 0) continue
    out[entry.slice(0, cut)] = entry.slice(cut + 1)
  }
  if (typeof out.displays === 'string' && out.displays !== '') {
    out.displays_list = out.displays.split(',').map((item) => item.trim()).filter((item) => item !== '')
  }
  return out
}
const question_for = (service_type) => ({ name: service_type, type: DNS_TYPE.PTR, class: CLASS_IN })
const records_of = (message) => [...message.answers, ...message.additionals]
const answer_map = (records) => {
  const by_name = new Map()
  for (const record of records) {
    if (!by_name.has(record.name)) by_name.set(record.name, [])
    by_name.get(record.name).push(record)
  }
  return by_name
}
const default_transport = async () => {
  const module = await import('rt:net').catch(the_error)
  if (module instanceof Error) return module
  return module.udp
}
const socket_of = async (state) => {
  if (state.socket !== null) return state.socket
  if (state.options.socket !== undefined && state.options.socket !== null) return state.options.socket
  const transport = state.options.transport ?? await default_transport()
  if (transport instanceof Error) return transport
  if (transport === null || typeof transport?.bind !== 'function') {
    return new Error('mdns: a UDP transport with bind() is required')
  }
  return attempt(() =>
    transport.bind({
      host: state.options.bind_host ?? '0.0.0.0',
      port: state.options.port ?? MDNS_PORT,
      reuseAddr: true,
    })
  )
}
const send_packet = async (state, bytes, to) => {
  if (state.socket === null) return new Error('mdns: socket is not bound')
  const result = await attempt(() => state.socket.send(bytes, to))
  return result instanceof Error ? result : null
}
const receive_packets = async (state, socket) => {
  const deliver = ([data, from]) => {
    if (!state.running || data === null || data === undefined) return
    state.handle_packet(data, from)
  }
  if (typeof socket[Symbol.asyncIterator] === 'function') {
    for await (const packet of socket) {
      if (!state.running) break
      deliver(packet)
    }
    return
  }
  if (typeof socket.recv === 'function') {
    while (state.running) {
      const packet = await attempt(() => socket.recv())
      if (packet instanceof Error) {
        state.record_error(packet)
        break
      }
      if (packet === null) break
      deliver(packet)
    }
  }
}
export const create_mdns = (options = {}) => {
  const id = typeof options.id === 'string' ? options.id.trim() : ''
  if (id === '') return new Error('mdns: id is required')
  const port = options.port ?? 7444
  if (!Number.isInteger(port) || port < 1 || port > 65535) return new Error('mdns: invalid service port')
  const service_type = options.service_type ?? MESH_SERVICE_TYPE
  const state = {
    options,
    id,
    port,
    service_type,
    instance: instance_name(id, service_type),
    host: options.host ?? host_target(id),
    address: options.address ?? '127.0.0.1',
    displays: Array.isArray(options.displays) ? options.displays.map((item) => String(item)) : [],
    ttl: Number.isInteger(options.ttl) && options.ttl > 0 ? options.ttl : DEFAULT_TTL,
    now: typeof options.now === 'function' ? options.now : () => Date.now(),
    socket: null,
    running: false,
    started_at: null,
    last_query: null,
    last_announce: null,
    last_error: null,
    errors: [],
    discovered: new Map(),
    timer_stops: [],
    receive_loop: null,
    emitter: create_emitter(),
    txt: txt_entries_for({ id, displays: options.displays ?? [], proto: options.proto ?? PROTOCOL_VERSION }),
  }
  const record_error = (error) => {
    const message = error instanceof Error ? error.message : String(error)
    state.last_error = message
    state.errors.push(message)
    if (state.errors.length > 50) state.errors.splice(0, state.errors.length - 50)
    state.emitter.emit('error', error instanceof Error ? error : new Error(message))
  }
  state.record_error = record_error
  const announce_records = () => {
    const answers = [
      { name: service_type, type: DNS_TYPE.PTR, class: CLASS_IN, ttl: state.ttl, target: state.instance },
      {
        name: state.instance,
        type: DNS_TYPE.SRV,
        class: CLASS_IN,
        ttl: state.ttl,
        priority: 0,
        weight: 0,
        port: state.port,
        target: state.host,
      },
      { name: state.instance, type: DNS_TYPE.TXT, class: CLASS_IN, ttl: state.ttl, entries: state.txt },
    ]
    if (ipv4_bytes(state.address) !== null) {
      answers.push({ name: state.host, type: DNS_TYPE.A, class: CLASS_IN, ttl: state.ttl, address: state.address })
    }
    return answers
  }
  const announce_bytes = () => encode_dns_message({ id: 0, flags: DNS_FLAGS.RESPONSE, answers: announce_records() })
  const query_bytes = () =>
    encode_dns_message({
      id: 0,
      flags: DNS_FLAGS.QUERY,
      questions: [question_for(service_type)],
    })
  const announce = async (to = null) => {
    const bytes = announce_bytes()
    const target = to ?? { host: MDNS_ADDRESS, port: MDNS_PORT }
    const sent = await send_packet(state, bytes, target)
    if (sent instanceof Error) {
      record_error(sent)
      return fail([sent.message])
    }
    state.last_announce = state.now()
    return { ok: true, bytes: bytes.length, to: target }
  }
  const query = async (to = null) => {
    const bytes = query_bytes()
    const target = to ?? { host: MDNS_ADDRESS, port: MDNS_PORT }
    const sent = await send_packet(state, bytes, target)
    if (sent instanceof Error) {
      record_error(sent)
      return fail([sent.message])
    }
    state.last_query = state.now()
    return { ok: true, bytes: bytes.length, to: target }
  }
  const prune = () => {
    const at = state.now()
    const removed = []
    for (const [peer_id, record] of [...state.discovered]) {
      if (record.expires_at !== null && at >= record.expires_at) {
        state.discovered.delete(peer_id)
        removed.push(peer_id)
      }
    }
    return removed
  }
  const merge_answers = (message, from) => {
    const records = records_of(message)
    const by_name = answer_map(records)
    const instances = new Set()
    for (const record of records) {
      if (record.type === DNS_TYPE.PTR && record.name.toLowerCase() === service_type.toLowerCase()) {
        if (typeof record.target === 'string' && record.target !== '') instances.add(record.target)
      }
      if (
        (record.type === DNS_TYPE.SRV || record.type === DNS_TYPE.TXT) &&
        record.name.toLowerCase().endsWith(`.${service_type.toLowerCase()}`)
      ) {
        instances.add(record.name)
      }
    }
    const at = state.now()
    const updated = []
    for (const instance of instances) {
      const names = by_name.get(instance) ?? []
      const srv = names.find((record) => record.type === DNS_TYPE.SRV) ?? null
      const txt_record = names.find((record) => record.type === DNS_TYPE.TXT) ?? null
      const txt = parse_txt_entries(txt_record?.entries ?? [])
      const label_id = instance.split('.')[0]
      const peer_id = typeof txt.id === 'string' && txt.id !== '' ? txt.id : label_id
      if (peer_id === state.id) continue
      const target = srv?.target ?? (typeof txt.host === 'string' ? txt.host : null)
      const address_records = target === null ? [] : (by_name.get(target) ?? [])
      const address_record = address_records.find((record) =>
        record.type === DNS_TYPE.A || record.type === DNS_TYPE.AAAA
      )
      const address = (typeof from?.host === 'string' && from.host !== '')
        ? from.host
        : (address_record?.address ?? null)
      const ttl = srv?.ttl ?? txt_record?.ttl ?? state.ttl
      const existing = state.discovered.get(peer_id)
      const record = {
        id: peer_id,
        instance,
        host: target,
        address: address ?? existing?.address ?? null,
        port: srv?.port ?? existing?.port ?? null,
        displays: Array.isArray(txt.displays_list) ? txt.displays_list : (existing?.displays ?? []),
        proto: Number.parseInt(txt.proto ?? '', 10) || existing?.proto || null,
        service: service_type,
        ttl,
        last_seen: at,
        expires_at: ttl > 0 ? at + ttl * 1000 : null,
      }
      state.discovered.set(peer_id, record)
      updated.push(record)
    }
    return updated
  }
  const handle_packet = (bytes, from = null) => {
    const decoded = decode_dns_message(bytes)
    if (!decoded.ok) {
      record_error(new Error(decoded.errors[0]))
      return decoded
    }
    const message = decoded.message
    const response = (message.flags & 0x8000) !== 0
    if (response) {
      const updated = merge_answers(message, from)
      for (const record of updated) state.emitter.emit('peer', record)
      return { ok: true, response: true, updated, discovered: status_of() }
    }
    const wanted = message.questions.some((question) =>
      question.name.toLowerCase() === service_type.toLowerCase() &&
      (question.type === DNS_TYPE.PTR || question.type === DNS_TYPE.ANY)
    )
    if (!wanted || !state.running) return { ok: true, response: false, responded: false }
    const bytes_to_send = announce_bytes()
    const target = from !== null && typeof from?.host === 'string' && from.host !== ''
      ? { host: from.host, port: from.port ?? MDNS_PORT }
      : { host: MDNS_ADDRESS, port: MDNS_PORT }
    attempt(() => send_packet(state, bytes_to_send, target))
    state.last_announce = state.now()
    return { ok: true, response: false, responded: true, to: target }
  }
  state.handle_packet = (bytes, from) => handle_packet(bytes, from)
  const discovered = () => {
    prune()
    return [...state.discovered.values()]
      .map((record) => ({ ...record }))
      .sort((left, right) => left.id.localeCompare(right.id))
  }
  const status_of = () => ({
    enabled: true,
    running: state.running,
    id: state.id,
    service: service_type,
    instance: state.instance,
    host: state.host,
    address: state.address,
    port: state.port,
    txt: [...state.txt],
    peers: state.discovered.size,
    discovered: discovered().map((record) => ({
      id: record.id,
      address: record.address,
      port: record.port,
      displays: [...record.displays],
    })),
    last_error: state.last_error,
  })
  const clear_timers = () => {
    for (const stop of state.timer_stops.splice(0)) stop()
  }
  const arm_timer = (ms, task) => {
    try {
      const timer = timeSignal(ms)
      const stop = effect(() => {
        const ticks = timer.value
        if (ticks <= 0) return
        task()
      })
      state.timer_stops.push(() => {
        if (typeof stop === 'function') stop()
        if (typeof timer.dispose === 'function') timer.dispose()
      })
    } catch {
      noop()
    }
  }
  const start = async () => {
    if (state.running) return { ok: true, port: state.port }
    const socket = await socket_of(state)
    if (socket instanceof Error) {
      record_error(socket)
      return fail([socket.message])
    }
    state.socket = socket
    state.running = true
    state.started_at = state.now()
    const on_receive_done = (result) => {
      if (result instanceof Error && state.running) record_error(result)
    }
    state.receive_loop = attempt(() => receive_packets(state, socket)).then(on_receive_done)
    const first_query = await query()
    const first_announce = await announce()
    if (!first_query.ok && !first_announce.ok) return fail(first_query.errors ?? first_announce.errors)
    if (Number.isInteger(options.announce_ms) && options.announce_ms > 0) {
      arm_timer(options.announce_ms, () => {
        announce()
      })
    }
    if (Number.isInteger(options.query_ms) && options.query_ms > 0) {
      arm_timer(options.query_ms, () => {
        query().catch(the_error)
      })
    }
    return { ok: true, port: state.port, service: service_type, instance: state.instance }
  }
  const stop = async () => {
    if (!state.running && state.socket === null) return { ok: true }
    state.running = false
    clear_timers()
    const socket = state.socket
    state.socket = null
    if (socket !== null && typeof socket.close === 'function') {
      await attempt(() => socket.close())
    }
    if (state.receive_loop !== null) {
      await attempt(() => state.receive_loop).catch(noop)
      state.receive_loop = null
    }
    return { ok: true }
  }
  return {
    id,
    port,
    service_type,
    instance: state.instance,
    host: state.host,
    get running() {
      return state.running
    },
    get socket() {
      return state.socket
    },
    start,
    stop,
    announce,
    query,
    handle_packet,
    discovered,
    prune,
    status: status_of,
    on: (event, handler) => state.emitter.on(event, handler),
    record_error,
  }
}

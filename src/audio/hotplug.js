import { FD, waitAny } from 'rt:os'
import { attempt, noop } from '../async.js'
import { readDir, readFile } from 'rt:io'
import { create_uevent_listener } from '../seat/netlink.js'
import { create_libc_transport } from '../seat/netlink-libc.js'
export const HOTPLUG_INTERVAL_MS = 2000
const CARD_NAME = /^card(\d+)$/
const READ_EVENTS = FD.READABLE | FD.ERROR | FD.HANGUP | FD.PEER_HANGUP
const decoder = new TextDecoder()
const read_text = async (io, path) => {
  const read = typeof io.readFile === 'function' ? io.readFile : readFile
  const raw = await attempt(() => read(path, { encoding: 'utf8' }))
  if (raw instanceof Error || raw === null || raw === undefined) return null
  return typeof raw === 'string' ? raw : decoder.decode(raw)
}
export const scan_sysfs_sound = async (options = {}) => {
  const io = options.io ?? { readDir, readFile }
  const root = typeof options.root === 'string' && options.root !== '' ? options.root : '/sys/class/sound'
  const list = typeof io.readDir === 'function' ? io.readDir : readDir
  const listed = await attempt(() => list(root))
  const entries = listed instanceof Error ? [] : listed
  const cards = []
  for (const entry of Array.isArray(entries) ? entries : []) {
    const match = CARD_NAME.exec(String(entry))
    if (match === null) continue
    const id = await read_text(io, `${root}/${match[0]}/id`)
    cards.push({ card: Number(match[1]), id: typeof id === 'string' ? id.trim() : '' })
  }
  return cards.sort((left, right) => left.card - right.card)
}
const is_sound_uevent = (event) =>
  event?.subsystem === 'sound' ||
  String(event?.devpath ?? '').includes('/sound/') ||
  String(event?.devname ?? '').startsWith('snd/')
export const create_hotplug = (options = {}) => {
  const interval_ms = Number.isFinite(options.interval_ms) && options.interval_ms >= 0
    ? options.interval_ms
    : HOTPLUG_INTERVAL_MS
  const scan = typeof options.scan === 'function' ? options.scan : () => scan_sysfs_sound(options)
  let signature = null
  let checked_at = null
  let pending = false
  let service_ref = null
  let listener = null
  let controller = null
  let loop_task = null
  const poll = async (service, now = Date.now(), force = false) => {
    service_ref = service
    if (pending) return null
    if (!force && checked_at !== null && now - checked_at < interval_ms) return null
    checked_at = now
    pending = true
    const found = await attempt(() => scan({ service, now }))
    pending = false
    if (found instanceof Error || found === null || found === undefined) return null
    const next = JSON.stringify(found)
    if (signature === null) {
      signature = next
      return null
    }
    if (next === signature) return null
    signature = next
    return typeof service?.rescan === 'function' ? attempt(() => service.rescan()) : null
  }
  const on_events = () => {
    if (service_ref === null) return
    const at = typeof service_ref.now === 'function' ? service_ref.now() : Date.now()
    void poll(service_ref, at, true).catch(noop)
  }
  const start_listener = () => {
    if (typeof options.scan === 'function' || options.timer === false) return
    try {
      listener = create_uevent_listener({
        transport: options.transport ?? create_libc_transport(),
        on_events,
        on_error: noop,
        window_ms: Number.isInteger(options.debounce_ms) ? options.debounce_ms : 0,
        filter: typeof options.filter === 'function' ? options.filter : is_sound_uevent,
      })
    } catch (error) {
      listener = null
      return
    }
    const active = new AbortController()
    controller = active
    loop_task = (async () => {
      const opened = await listener.start()
      if (!opened.ok) return
      while (!active.signal.aborted) {
        const fd = listener.fd()
        if (!Number.isInteger(fd) || fd < 0) break
        const ready = await attempt(() => waitAny([{ fd, events: READ_EVENTS }], { signal: active.signal }))
        if (active.signal.aborted) return
        if (ready instanceof Error) {
          if (ready.name === 'AbortError' || ready.code === 'ABORT_ERR') return
          continue
        }
        if (!Array.isArray(ready) || ready.length === 0) continue
        const at = typeof service_ref?.now === 'function' ? service_ref.now() : Date.now()
        await attempt(() => listener.pump(at))
      }
    })().catch(noop).finally(() => {
      if (controller === active) controller = null
    })
  }
  const dispose = async () => {
    const active = controller
    controller = null
    if (active !== null) active.abort()
    const task = loop_task
    loop_task = null
    if (task !== null) await attempt(() => task).catch(noop)
    const current = listener
    listener = null
    if (current !== null) await attempt(() => current.stop()).catch(noop)
    service_ref = null
    return null
  }
  start_listener()
  return { interval_ms, poll, dispose, signature: () => signature }
}

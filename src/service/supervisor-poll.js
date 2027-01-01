import { waitAny } from 'rt:os'
import { attempt, the_error } from '../async.js'
import { next_notify } from './notify.js'
import { drain_entry_notify, entry_triggered } from './supervisor-sockets.js'
const READ_EVENTS = 1 | 8 | 16 | 0x2000
const is_abort = (error) => error?.name === 'AbortError' || error?.code === 'ABORT_ERR'
export const create_poll_runtime = ({
  entries,
  options,
  is_stopping,
  get_manager,
  apply_notify,
  start_unit,
}) => {
  let controller = null
  let loop_task = null
  const notify_tasks = new Map()
  const poll_once = async (ready = null) => {
    if (is_stopping()) return null
    const manager = get_manager()
    if (manager !== null) await Promise.resolve().then(() => manager.pump()).catch(the_error)
    for (const entry of entries.values()) {
      const messages = await drain_entry_notify(entry, options)
      for (const text of messages) apply_notify(entry, text)
    }
    const ready_map = ready instanceof Map ? ready : null
    for (const entry of entries.values()) {
      if (!entry.on_demand || entry.child !== null || entry.activating || entry.stopping) continue
      if (entry.record.active === 'active') continue
      if (await entry_triggered(entry, options, ready_map)) start_unit(entry, { force: true }).catch(the_error)
    }
    return null
  }
  const watched = () => {
    const fds = []
    for (const entry of entries.values()) {
      if (!entry.on_demand || entry.listeners.length === 0) continue
      for (const listener of entry.listeners) {
        if (typeof listener?.fd === 'number' && listener.fd >= 0) {
          fds.push({ fd: listener.fd, events: READ_EVENTS })
        }
      }
    }
    return fds
  }
  const stop_notify_task = async (entry, current) => {
    current.controller.abort()
    await attempt(() => current.task)
    if (notify_tasks.get(entry) === current) notify_tasks.delete(entry)
    return null
  }
  const sync_notify_tasks = async () => {
    if (is_stopping()) return null
    for (const [entry, current] of [...notify_tasks.entries()]) {
      if (entry.notify_socket !== current.socket) await stop_notify_task(entry, current)
    }
    for (const entry of entries.values()) {
      if (is_stopping()) break
      const socket = entry.notify_socket
      if (socket === null || socket === undefined || socket.dgram === null || socket.dgram === undefined) continue
      const existing = notify_tasks.get(entry)
      if (existing !== undefined && existing.socket === socket) continue
      const notify_controller = new AbortController()
      let task = null
      task = (async () => {
        while (!is_stopping() && !notify_controller.signal.aborted && entry.notify_socket === socket) {
          const text = await next_notify(socket, {
            signal: notify_controller.signal,
            max_bytes: options.notify_options?.max_bytes,
          })
          if (is_stopping() || notify_controller.signal.aborted || entry.notify_socket !== socket) break
          if (text instanceof Error || text === null) break
          apply_notify(entry, text)
        }
      })().catch(the_error).finally(() => {
        const current = notify_tasks.get(entry)
        if (current !== undefined && current.controller === notify_controller) notify_tasks.delete(entry)
      })
      notify_tasks.set(entry, { socket, controller: notify_controller, task })
    }
    return null
  }
  const stop_poll_loop = async () => {
    const active = controller
    controller = null
    if (active !== null) active.abort()
    const task = loop_task
    loop_task = null
    if (task !== null) await attempt(() => task)
    for (const [entry, current] of [...notify_tasks.entries()]) await stop_notify_task(entry, current)
    return null
  }
  const start_loop = () => {
    if (is_stopping()) return
    sync_notify_tasks().catch(the_error)
    const initial = watched()
    if (initial.length === 0) return
    const active = new AbortController()
    controller = active
    let task = null
    task = (async () => {
      while (!is_stopping() && !active.signal.aborted) {
        const fds = watched()
        if (fds.length === 0) break
        const waited = await attempt(() => waitAny(fds, { signal: active.signal }))
        if (is_stopping() || active.signal.aborted) break
        if (waited instanceof Error) {
          if (is_abort(waited)) break
          continue
        }
        if (waited.length === 0) continue
        const ready = new Map(waited.map((entry) => [entry.fd, entry.events]))
        await poll_once(ready)
      }
    })().catch(the_error).finally(() => {
      if (loop_task === task) {
        loop_task = null
        if (controller === active) controller = null
      }
    })
    loop_task = task
  }
  const schedule_poll = () => {
    if (is_stopping()) return
    if (controller !== null) controller.abort()
    start_loop()
  }
  const ensure_poll_loop = () => {
    if (is_stopping()) return
    if (controller !== null) controller.abort()
    start_loop()
  }
  return { poll_once, stop_poll_loop, schedule_poll, ensure_poll_loop }
}

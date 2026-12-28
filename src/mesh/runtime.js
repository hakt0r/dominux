// runtime — pumps the real local X adapters in the service loop: the source
// connection drains DAMAGE/window events and captures frames, the proxy
// connection feeds input events into sessions, the clipboard connection relays
// selection events, and the inject connection is drained to avoid backlog.

import { create_loop } from './loop.js'

const the_error = (error) => error
const as_errors = (value) => (Array.isArray(value) ? value : [String(value ?? 'error')])

const pump_events = async (connection, parse_options) => {
  if (connection === null || connection === undefined || typeof connection.pump !== 'function') {
    return { ok: true, events: [] }
  }
  const events = await Promise.resolve().then(() => connection.pump(parse_options ?? {})).catch(the_error)
  if (events instanceof Error) return { ok: false, errors: [events.message] }
  return { ok: true, events: Array.isArray(events) ? events : [] }
}

const collect = (list, result, fallback) => {
  if (result === null || result === undefined) return
  if (result instanceof Error) {
    list.push(result.message)
    return
  }
  if (result.ok === false) {
    for (const error of as_errors(result.errors ?? fallback)) list.push(error)
  }
}

export const pump_once = async ({ manager, connections = {}, options = {} }) => {
  const errors = []
  const summary = { frames: 0, events: 0, inputs: 0, clipboard: 0, injected: 0 }
  if (typeof manager.source?.pump === 'function') {
    const result = await Promise.resolve().then(() => manager.source.pump({})).catch(the_error)
    collect(errors, result, 'source pump failed')
    if (result?.frames !== undefined) summary.frames += result.frames.length
  }
  const proxy_events = await pump_events(connections.proxy, options.source_parse_options)
  collect(errors, proxy_events, 'proxy pump failed')
  if (proxy_events.events.length > 0) {
    summary.events += proxy_events.events.length
    if (typeof manager.pump_input === 'function') {
      const result = await Promise.resolve().then(() => manager.pump_input(proxy_events.events)).catch(the_error)
      collect(errors, result, 'input pump failed')
      if (result?.results !== undefined) summary.inputs += result.results.length
    }
  }
  const clipboard_events = await pump_events(connections.clipboard, options.clipboard_parse_options)
  collect(errors, clipboard_events, 'clipboard pump failed')
  if (clipboard_events.events.length > 0) {
    summary.clipboard += clipboard_events.events.length
    const result = await Promise.resolve()
      .then(() => manager.clipboard?.handle_events?.(clipboard_events.events))
      .catch(the_error)
    collect(errors, result, 'clipboard event failed')
  }
  if (manager.clipboard !== null && manager.clipboard !== undefined && typeof manager.clipboard.refresh === 'function') {
    const refreshed = await Promise.resolve().then(() => manager.clipboard.refresh()).catch(the_error)
    if (refreshed instanceof Error) errors.push(refreshed.message)
    else if (refreshed?.ok === false) errors.push(...as_errors(refreshed.errors ?? 'clipboard refresh failed'))
  }
  const inject_events = await pump_events(connections.inject, options.inject_parse_options)
  if (inject_events.ok === false) errors.push(...inject_events.errors)
  else summary.injected += inject_events.events.length
  return { ok: errors.length === 0, errors, summary }
}

export const create_x_runtime = ({ manager, connections = {}, options = {}, log = null }) => {
  const errors = []
  const pump = () => pump_once({ manager, connections, options }).then((result) => {
    if (result.ok === false && log !== null) {
      errors.push(...result.errors)
      if (errors.length > 20) errors.splice(0, errors.length - 20)
    }
    return result
  })
  const interval_ms = Number.isInteger(options.interval_ms)
    ? options.interval_ms
    : Math.max(1, Math.round(1000 / (manager?.config?.fps ?? 20)))
  const loop = create_loop({
    interval_ms,
    task: pump,
    on_error: (error) => {
      if (log !== null) log('pump_error', { error: error.message })
    },
  })
  return {
    connections,
    loop,
    pump,
    start: () => loop.start(),
    stop: () => loop.stop(),
    tick: () => loop.tick(),
    status: () => ({ ...loop.status(), errors_seen: errors.length, last_errors: [...errors] }),
  }
}

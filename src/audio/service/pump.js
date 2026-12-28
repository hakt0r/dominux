// pump — per-tick playback/record stream events and record memblock pulls.

import {
  overflow_payload,
  request_payload,
  simple_ack,
  started_payload,
  underflow_payload,
} from '../pulse/serialize.js'

const the_error = (error) => error

const stream_statuses = async (service) => {
  const list = await Promise.resolve().then(() => service.engine.streams()).catch(the_error)
  if (!Array.isArray(list)) return new Map()
  return new Map(list.map((entry) => [entry.id, entry]))
}

const queue = (session, payload) => session.queue_payload(payload) instanceof Error

const playback_request_missing = (stream, queued) => {
  const tlength = Number.isInteger(stream.buffer_attr?.tlength) ? stream.buffer_attr.tlength : 0
  const in_flight = Math.max(0, Number.isFinite(stream.request_credit) ? stream.request_credit : 0)
  return Math.max(0, tlength - queued - in_flight)
}

const request_threshold = (stream) => {
  const minreq = stream.buffer_attr?.minreq
  return Number.isInteger(minreq) && minreq > 0 ? minreq : 1
}

const send_request = (stream, session, missing, counts) => {
  if (missing <= 0) return
  if (queue(session, request_payload(stream.channel, missing))) return
  stream.request_credit = Math.max(0, Number.isFinite(stream.request_credit) ? stream.request_credit : 0) + missing
  stream.request_sent = true
  counts.frames += 1
}

const pump_playback = (service, stream, session, statuses, counts) => {
  const status = statuses.get(stream.engine_id)
  const queued = Number.isInteger(status?.queued_bytes) ? status.queued_bytes : 0
  if (status !== undefined && Number.isInteger(status.position_frames)) {
    stream.read_index = status.position_frames
  }
  if (stream.drain_pending && queued === 0) {
    queue(session, simple_ack(stream.drain_tag))
    stream.drain_pending = false
    stream.drain_tag = null
    stream.started = false
    counts.frames += 1
    return
  }
  if (stream.corked) return
  if (stream.overflow_pending) {
    queue(session, overflow_payload(stream.channel))
    stream.overflow_pending = false
    service.state.stats.overflows += 1
    counts.frames += 1
  }
  if (!stream.started) {
    const prebuf = stream.buffer_attr.prebuf ?? 0
    const ready = queued > 0 && (stream.force_start === true || prebuf === 0 || queued >= prebuf)
    if (ready) {
      stream.started = true
      stream.force_start = false
      queue(session, started_payload(stream.channel))
      counts.frames += 1
    }
  }
  if (stream.started && queued === 0 && !stream.drain_pending) {
    queue(session, underflow_payload(stream.channel, stream.write_index ?? 0, session.version))
    service.state.stats.underruns += 1
    stream.started = false
    stream.underrun_for = stream.write_index ?? 0
    stream.request_sent = false
    counts.frames += 1
  }
  if (stream.drain_pending) return
  const missing = playback_request_missing(stream, queued)
  if (missing > 0 && (missing >= request_threshold(stream) || queued === 0)) {
    send_request(stream, session, missing, counts)
  }
}

const record_interval_ms = (stream) => {
  const fragsize = stream.buffer_attr?.fragsize ?? 0
  const rate = stream.sample_spec?.rate ?? 0
  const frame_size = stream.frame_size ?? 0
  if (fragsize <= 0 || rate <= 0 || frame_size <= 0) return 0
  return (fragsize * 1000) / (rate * frame_size)
}

const pump_record = async (service, stream, session, counts) => {
  if (stream.corked) return
  const fragsize = stream.buffer_attr.fragsize ?? 0
  if (!Number.isInteger(fragsize) || fragsize <= 0) return
  const now = service.now()
  const due = Number.isFinite(stream.next_pull_ms) ? stream.next_pull_ms : 0
  if (now < due) return
  const pulled = await Promise.resolve()
    .then(() => service.engine.stream_pull(stream.engine_id, fragsize))
    .catch(the_error)
  if (pulled instanceof Error || !(pulled instanceof Uint8Array) || pulled.length === 0) return
  const failure = session.queue_frame({ channel: stream.channel, offset: 0, flags: 0, payload: pulled })
  if (failure instanceof Error) return
  const interval = record_interval_ms(stream)
  stream.next_pull_ms = interval > 0 ? now + interval : 0
  stream.write_index = (stream.write_index ?? 0) + pulled.length
  counts.frames += 1
}

export const pump_streams = async (service, counts) => {
  const statuses = await stream_statuses(service)
  for (const stream of service.state.sink_inputs.values()) {
    const session = service.state.clients.get(stream.client)?.session ?? null
    if (session === null || session.phase !== 'ready' || session.closed || session.closing) continue
    pump_playback(service, stream, session, statuses, counts)
  }
  for (const stream of service.state.source_outputs.values()) {
    const session = service.state.clients.get(stream.client)?.session ?? null
    if (session === null || session.phase !== 'ready' || session.closed || session.closing) continue
    await pump_record(service, stream, session, counts)
  }
}

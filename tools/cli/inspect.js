import { env } from 'rt:io'
import { onSignal, SIG } from 'rt:os'
import { inspect_base } from '../../src/inspect/paths.js'
import { is_tty } from './paths.js'
import { read_snapshots } from '../../src/inspect/snapshot.js'
import { bars_for, find_overlay, find_server, head_of } from '../../src/inspect/summary.js'
import { out_of, err_of } from './output.js'
import { run_profile } from '../../src/inspect/profile.js'

const DEFAULT_INTERVAL_MS = 1000
const DEFAULT_TRACE_COUNT = 40
const round = (value, digits = 1) => {
  const number = Number(value)
  return Number.isFinite(number) ? number.toFixed(digits) : '—'
}
const age_text = (at, updated) => `${round(Math.max(0, at - (Number(updated) || at)) / 1000, 1)}s`
const phase_lines = (server) => {
  const phases = Object.entries(server?.phases ?? {})
    .map(([name, entry]) => ({ name, ...entry }))
    .sort((left, right) => Number(right.avgMs) - Number(left.avgMs))
  return phases.filter((entry) => Number(entry.avgMs) > 0).slice(0, 8)
}
const mark_lines = (bar, count = 4) => {
  const marks = Array.isArray(bar?.tray?.marks) ? bar.tray.marks.slice(-count) : []
  return marks.map((mark) => `${mark.label}${mark.detail ? ` ${mark.detail}` : ''}`)
}
const latency_line = (entry = {}) =>
  `avg ${round(entry.avgMs, 2)} p95 ${round(entry.p95Ms, 2)} max ${round(entry.maxMs, 2)} ms`
const stage_line = (latency = {}) =>
  [
    `queue ${round(latency.queue?.avgMs, 2)}`,
    `fence ${round(latency.fence?.avgMs, 2)}`,
    `paint ${round(latency.paint?.avgMs, 2)}`,
    `compose ${round(latency.compose?.avgMs, 2)}`,
    `complete ${round(latency.complete?.avgMs, 2)}`,
  ].join('  ')
const late_line = (entry = {}) =>
  `late ${entry.late ?? 0} (fence ${entry.lateFence ?? 0} server ${entry.lateServer ?? 0})  ` +
  `slipped ${entry.slipped ?? 0}`
const present_lines = (present) => {
  if (present === null || present === undefined) return []
  const modes = present.modes ?? {}
  const latency = present.latency ?? {}
  const summary = [
    `present ${present.count ?? 0} (${present.windowCount ?? 0}/s)`,
    `mode flip ${modes.sampled ?? 0} direct ${modes.direct ?? 0} copy ${modes.copy ?? 0}`,
    late_line(present),
    `expired ${present.expired ?? 0}`,
    `missing ${present.missing ?? 0}`,
  ].join('  ')
  const lines = [summary, `latency ${latency_line(latency.total)}  ${stage_line(latency)}`]
  for (const client of (Array.isArray(present.clients) ? present.clients : []).slice(0, 8)) {
    const cause = client.lastCause === '' || client.lastCause === undefined ? '' : ` (${client.lastCause})`
    const row = [
      `  client ${client.id}`,
      `count ${client.count}`,
      `flip ${client.flip}`,
      `copy ${client.copy}`,
      late_line(client),
      `total ${latency_line(client.latency?.total)}`,
      stage_line(client.latency),
      `${client.lastMode}${cause}`,
    ].join('  ')
    lines.push(row)
  }
  return lines
}
const trace_text = (entry) => {
  const { t, cat, ...rest } = entry
  const fields = Object.entries(rest).map(([key, value]) => `${key}=${value}`).join(' ')
  return `${cat}${fields === '' ? '' : ` ${fields}`}`
}
const trace_lines = (traces, category = '') => {
  const wanted = category === '' ? traces : traces.filter((entry) => entry.cat === category)
  if (wanted.length === 0) return ['trace (empty)']
  const newest = Number(wanted[wanted.length - 1].t) || 0
  return wanted.map((entry) => {
    const offset = Math.round((Number(entry.t) - newest) * 10) / 10
    return `  ${offset >= 0 ? '+' : ''}${offset}ms ${trace_text(entry)}`
  })
}
export const format_inspect = (records, { at = Date.now(), ttlMs = 5000, trace = 0, category = '' } = {}) => {
  const server = find_server(records, at, ttlMs)
  const bars = bars_for(records, at, ttlMs)
  const overlay = find_overlay(records)
  const head = head_of(server)
  const lines = []
  if (server === null) {
    lines.push('dominux inspect: no live metrics snapshot')
    lines.push('the server has no inspect feed (server 0.12.8+ writes it); restart the session after updating')
    return { text: lines.join('\n'), server: null, bars, overlay, head: null }
  }
  lines.push(`server ${server.version || '?'}  pid ${server.pid || '?'}  display :${server.display ?? '?'}  age ${age_text(at, server.updatedAt)}`)
  const tick = server.tick ?? {}
  lines.push(`tick   ${round(tick.fps)}/s  work ${round(tick.workMs, 2)} ms (max ${round(tick.workMaxMs, 2)})  poll ${round(tick.pollMs, 2)} ms  clients ${tick.clients ?? 0}  presents ${tick.presents ?? 0}  slow ${tick.slow ?? 0}`)
  const compose = server.compose ?? {}
  lines.push(`compose ${round(compose.avgMs, 2)} ms (max ${round(compose.maxMs, 2)})  ${round(compose.avgRects, 1)} rects  heads ${compose.heads ?? 0}  frames ${compose.frames ?? 0}  fps ${round(compose.fps)}`)
  if (head !== null) {
    lines.push(`head   ${head.name}${head.width && head.height ? ` ${head.width}x${head.height}` : ''}${head.refreshHz ? ` @${head.refreshHz}` : ''}  ${head.live ? 'live' : 'stale'}  fps ${round(head.fps)}  interval ${round(head.intervalMs)} ms  p95 ${round(head.p95Ms)} ms  dropped ${head.dropped ?? 0}  idle ${head.idle ?? 0}`)
  }
  const phases = phase_lines(server)
  if (phases.length > 0) {
    lines.push(`phases ${phases.map((entry) => `${entry.name}=${round(entry.avgMs, 2)}ms(max ${round(entry.maxMs, 2)})`).join('  ')}`)
  }
  lines.push(...present_lines(server.present))
  const traces = Array.isArray(server.trace) ? server.trace : []
  const count = Math.max(0, Math.trunc(Number(trace) || 0))
  if (count > 0) {
    lines.push(`trace ${count} from ${traces.length}`)
    lines.push(...trace_lines(traces.slice(-count), category))
  }
  lines.push(`bars   ${bars.length} live${bars.length === 0 ? '' : `  ${bars.map((bar) => `${bar.output}@${round(bar.frame?.fps)}fps`).join(' ')}`}`)
  for (const bar of bars) {
    const frame = bar.frame ?? {}
    lines.push(`  ${bar.output}${bar.primary ? '*' : ''} ${bar.backend} ${bar.width}x${bar.height}  cfg ${bar.configuredFps}  fps ${round(frame.fps)}  render ${round(frame.renderMs, 2)} ms  present ${round(frame.presentMs, 2)} ms  loop ${round(frame.loopMs, 1)} ms  skipped ${frame.skipped ?? 0}`)
    const marks = mark_lines(bar)
    if (marks.length > 0) lines.push(`    marks ${marks.join(' | ')}`)
  }
  if (overlay !== null) lines.push(`overlay pid ${overlay.pid ?? '?'}  ${overlay.width}x${overlay.height} at ${overlay.x},${overlay.y}`)
  return { text: lines.join('\n'), server, bars, overlay, head }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
export const run = async (argv = [], flags = {}, options = {}) => {
  const out = out_of(options), err = err_of(options), read_env = options.read_env ?? env
  if (flags.profile !== undefined && flags.profile !== false) {
    const profile = await run_profile(flags)
    if (profile instanceof Error) {
      err(`dominux inspect: ${profile.message}`)
      return 1
    }
    out(flags.json === true ? JSON.stringify(profile, null, 2) : profile.text)
    return 0
  }
  const base = flags.dir ?? options.base ?? inspect_base(read_env)
  const interval = Math.max(100, Math.trunc(Number(flags.interval) || DEFAULT_INTERVAL_MS))
  const trace = flags.trace === true ? DEFAULT_TRACE_COUNT : Math.max(0, Math.trunc(Number(flags.trace) || 0))
  const category = typeof flags.category === 'string' ? flags.category : ''
  const render = async () => {
    const at = Date.now()
    const records = await read_snapshots(base).catch(() => [])
    const result = format_inspect(records, { at, ttlMs: flags.all === true ? Number.POSITIVE_INFINITY : 5000, trace, category })
    if (flags.json === true) {
      const server = result.server
      out(JSON.stringify({
        dir: base,
        at,
        server,
        head: result.head,
        bars: result.bars,
        overlay: result.overlay,
        present: server?.present ?? null,
        trace: trace > 0 ? (server?.trace ?? []).slice(-trace) : [],
      }, null, 2))
    } else out(result.text)
    return result
  }
  if (flags.watch !== true) {
    await render()
    return 0
  }
  const stop = onSignal(SIG.SIGTERM), interrupt = onSignal(SIG.SIGINT)
  while (stop.value === 0 && interrupt.value === 0) {
    if (flags.json !== true && await is_tty()) out('\x1b[2J\x1b[H')
    await render()
    await sleep(interval)
  }
  stop.dispose?.()
  interrupt.dispose?.()
  return 0
}

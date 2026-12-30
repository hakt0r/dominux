import { env } from 'rt:io'
import { onSignal, SIG } from 'rt:os'
import { inspect_base } from '../../src/inspect/paths.js'
import { is_tty } from './paths.js'
import { read_snapshots } from '../../src/inspect/snapshot.js'
import { bars_for, find_overlay, find_server, head_of } from '../../src/inspect/summary.js'
import { out_of } from './output.js'

const DEFAULT_INTERVAL_MS = 1000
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
export const format_inspect = (records, { at = Date.now(), ttlMs = 5000 } = {}) => {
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
    lines.push(`head   ${head.name}${head.width && head.height ? ` ${head.width}x${head.height}` : ''}${head.refreshHz ? ` @${head.refreshHz}` : ''}  ${head.live ? 'live' : 'stale'}  fps ${round(head.fps)}  interval ${round(head.intervalMs)} ms  p95 ${round(head.p95Ms)} ms  dropped ${head.dropped ?? 0}`)
  }
  const phases = phase_lines(server)
  if (phases.length > 0) {
    lines.push(`phases ${phases.map((entry) => `${entry.name}=${round(entry.avgMs, 2)}ms(max ${round(entry.maxMs, 2)})`).join('  ')}`)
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
  const out = out_of(options), read_env = options.read_env ?? env
  const base = flags.dir ?? options.base ?? inspect_base(read_env)
  const interval = Math.max(100, Math.trunc(Number(flags.interval) || DEFAULT_INTERVAL_MS))
  const render = async () => {
    const at = Date.now()
    const records = await read_snapshots(base).catch(() => [])
    const result = format_inspect(records, { at, ttlMs: flags.all === true ? Number.POSITIVE_INFINITY : 5000 })
    if (flags.json === true) {
      out(JSON.stringify({ dir: base, at, server: result.server, head: result.head, bars: result.bars, overlay: result.overlay }, null, 2))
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

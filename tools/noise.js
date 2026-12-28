import { args } from 'rt:os'
import { env, readFile, remove, stat, writeFile } from 'rt:io'
import { Command } from 'rt:process'
import { parse } from './cli/args.js'
import { kill_quietly } from './session/children.js'
import { wait_for } from './session/wait.js'
import { BUCKETS, classify } from './noise-patterns.js'
import { the_error, the_null } from '../src/async.js'
const DISPLAY_MIN = 88
const DISPLAY_MAX = 93
const SOCKET_WAIT_MS = 15000
const SOCKET_POLL_MS = 100
const CLIENT_TIMEOUT_MS = 5000
const SERVER_GRACE_MS = 2000
const EXEMPLAR_WIDTH = 76
const CLIENTS = Object.freeze([
  { name: 'xdpyinfo', args: [] },
  { name: 'xrdb', args: [] },
  { name: 'xsetroot', args: [] },
  { name: 'xeyes', args: [] },
  { name: 'xclock', args: [] },
  { name: 'xterm', args: [] },
  { name: 'glxinfo', args: ['-B'] },
  { name: 'xdpyinfo', args: ['-ext', 'GLX'] },
  { name: 'terminator', args: ['--version'] },
])
const HERE = new URL('.', import.meta.url).pathname
const SHARE = HERE.replace(/\/tools\/?$/, '')
const SERVER_ENTRY = `${SHARE}/src/main.js`
const NATIVE_DIR = `${SHARE}/native`
const socket_of = (display) => `/tmp/.X11-unix/X${display}`
const lock_of = (display) => `/tmp/.X${display}-lock`
const scratch_of = (display) => `/tmp/dominux-noise-${display}.log`
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const range = (min, max) => Array.from({ length: max - min + 1 }, (_, index) => min + index)
const stat_of = (path) => Promise.resolve().then(() => stat(path)).catch(the_error)
const exists = async (path) => !((await stat_of(path)) instanceof Error)
const jsrex_from_maps = (maps) => {
  for (const line of String(maps).split('\n')) {
    const match = /\s(\/[^\s]+)$/.exec(line)
    if (match !== null && /(^|\/)jsrex$/.test(match[1])) return match[1]
  }
  return null
}
const exe_path = async () => {
  const maps = await readFile('/proc/self/maps', { encoding: 'utf8' }).catch(the_null)
  const mapped = maps === null ? null : jsrex_from_maps(maps)
  if (mapped !== null) return mapped
  const cmdline = await readFile('/proc/self/cmdline', { encoding: 'utf8' }).catch(the_null)
  const argv0 = cmdline === null ? '' : String(cmdline).split('\0')[0]
  if (argv0.startsWith('/')) return argv0
  return env('DOMINUX_JSREX') ?? 'jsrex'
}
const pid_alive = (pid) => exists(`/proc/${pid}`)
const lock_pid = async (display) => {
  const text = await readFile(lock_of(display), { encoding: 'utf8' }).catch(the_null)
  if (text === null) return null
  const pid = Number(String(text).trim())
  return Number.isInteger(pid) && pid > 0 ? pid : null
}
const display_free = async (display) => {
  if (await exists(socket_of(display))) return false
  const pid = await lock_pid(display)
  if (pid === null) return true
  if (await pid_alive(pid)) return false
  await remove(lock_of(display)).catch(the_error)
  return true
}
const find_display = async (candidates) => {
  for (const display of candidates) if (await display_free(display)) return display
  return null
}
const server_args = (display) => ['run', SERVER_ENTRY, '--', `:${display}`, '-noauth', '-headless']
const server_env = () => {
  const existing = env('LD_LIBRARY_PATH')
  return { LD_LIBRARY_PATH: existing ? `${NATIVE_DIR}:${existing}` : NATIVE_DIR }
}
const collect_stream = async (stream, source, lines) => {
  if (stream === null) return
  for await (const line of stream.lines()) {
    if (line.trim().length === 0) continue
    lines.push({ source, line })
  }
}
const stop_server = async (child) => {
  kill_quietly(child, 'SIGTERM')
  const status = await Promise.race([child.status.catch(the_error), sleep(SERVER_GRACE_MS)])
  if (status instanceof Error || status === undefined) {
    kill_quietly(child, 'SIGKILL')
    await child.status.catch(the_error)
  }
}
const which = async (name) => {
  const result = await new Command('sh', {
    args: ['-c', `command -v ${name}`],
    stdin: 'null',
    stdout: 'piped',
    stderr: 'null',
  }).output().catch(the_error)
  if (result instanceof Error) return false
  return result.success === true && String(result.stdout).trim() !== ''
}
const spawn_client = (client, display) =>
  new Command(client.name, {
    args: client.args,
    stdin: 'null',
    stdout: 'null',
    stderr: 'piped',
    env: { DISPLAY: `:${display}` },
  }).spawn()
const finish_timed_out = async (child) => {
  kill_quietly(child, 'SIGTERM')
  await Promise.race([child.status.catch(the_error), sleep(1000)])
  kill_quietly(child, 'SIGKILL')
  await child.status.catch(the_error)
}
const record_client_lines = (err, source, lines) => {
  for (const line of String(err instanceof Error ? '' : err).split('\n')) {
    if (line.trim().length > 0) lines.push({ source, line })
  }
}
const run_client = async (client, display, lines) => {
  const child = spawn_client(client, display)
  const stderr_promise = child.stderr === null ? Promise.resolve('') : child.stderr.text()
  const winner = await Promise.race([
    child.status.then((status) => ({ timedOut: false, status })),
    sleep(CLIENT_TIMEOUT_MS).then(() => ({ timedOut: true, status: null })),
  ])
  if (winner.timedOut) await finish_timed_out(child)
  const err = await stderr_promise.catch(the_error)
  record_client_lines(err, client.name, lines)
  return { name: client.name, skipped: false, timedOut: winner.timedOut, code: winner.status?.code ?? null }
}
const strip_ansi = (line) => line.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '')
const truncate = (text, width = EXEMPLAR_WIDTH) => text.length <= width ? text : `${text.slice(0, width - 1)}…`
const tally_line = (raw, counts, exemplars) => {
  const clean = strip_ansi(raw).trim()
  if (clean.length === 0) return null
  const entry = classify(clean)
  counts.set(entry.id, (counts.get(entry.id) ?? 0) + 1)
  if (!exemplars.has(entry.id)) exemplars.set(entry.id, clean)
  return entry
}
const build_buckets = (lines) => {
  const counts = new Map()
  const exemplars = new Map()
  let total = 0
  for (const { line } of lines) if (tally_line(line, counts, exemplars) !== null) total += 1
  const buckets = BUCKETS.map((entry) => ({
    id: entry.id,
    owner: entry.owner,
    severity: entry.severity,
    count: counts.get(entry.id) ?? 0,
    exemplar: exemplars.get(entry.id) ?? '',
  }))
  buckets.sort((a, b) => (b.count - a.count) || a.id.localeCompare(b.id))
  return { buckets, total }
}
const build_report = (lines, context) => {
  const { buckets, total } = build_buckets(lines)
  const errors = buckets.reduce((sum, bucket) => bucket.severity === 'error' ? sum + bucket.count : sum, 0)
  return {
    display: context.display,
    budget: context.budget,
    clients: context.results,
    total,
    errors,
    verdict: errors > context.budget ? 'FAIL' : 'PASS',
    buckets,
    scratch: context.scratch,
  }
}
const paint = (text, severity, enabled) => {
  if (!enabled) return text
  const code = severity === 'error' ? '31' : severity === 'warn' ? '33' : '2'
  return `\u001b[${code}m${text}\u001b[0m`
}
const print_buckets = (report, color) => {
  const width = Math.max(...report.buckets.map((bucket) => bucket.id.length), 8)
  for (const bucket of report.buckets) {
    const exemplar = bucket.exemplar ? truncate(bucket.exemplar) : '—'
    console.log(
      paint(`${bucket.id.padEnd(width)} ${String(bucket.count).padStart(4)}  ${exemplar}`, bucket.severity, color),
    )
  }
}
const print_report = (report, color) => {
  const run = report.clients.filter((client) => !client.skipped)
  const skipped = report.clients.filter((client) => client.skipped)
  const timedOut = run.filter((client) => client.timedOut)
  console.log(
    `dominux noise :${report.display} — ${report.total} lines, ${report.errors} error(s), budget ${report.budget}`,
  )
  console.log(`clients: ${run.length} run, ${skipped.length} skipped, ${timedOut.length} timed out`)
  print_buckets(report, color)
  const verdict = `verdict: ${report.verdict} — ${report.errors} error(s) vs budget ${report.budget}`
  console.log(paint(verdict, report.verdict === 'PASS' ? 'info' : 'error', color))
  console.log(`scratch log: ${report.scratch}`)
}
const budget_of = (flags) => Number.isFinite(Number(flags.budget)) ? Math.max(0, Math.floor(Number(flags.budget))) : 0
const candidates_for = (flags) => {
  const requested = Number(flags.display)
  return Number.isInteger(requested) && requested >= 0 ? [requested] : range(DISPLAY_MIN, DISPLAY_MAX)
}
const spawn_server_process = (display, exe) =>
  new Command(exe, {
    args: server_args(display),
    cwd: SHARE,
    env: server_env(),
    stdin: 'null',
    stdout: 'piped',
    stderr: 'piped',
  }).spawn()
const run_clients = async (display, lines) => {
  const results = []
  for (const client of CLIENTS) {
    if (!await which(client.name)) {
      results.push({ name: client.name, skipped: true, timedOut: false, code: null })
      continue
    }
    results.push(await run_client(client, display, lines))
  }
  return results
}
const boot_and_run = async (display, child, lines) => {
  const booted = await wait_for(socket_of(display), child, { timeout: SOCKET_WAIT_MS, poll: SOCKET_POLL_MS })
  if (!booted) return { booted: false, results: [] }
  return { booted: true, results: await run_clients(display, lines) }
}
const cleanup_server = async (display, child, pumps) => {
  await stop_server(child)
  await Promise.all(pumps.map((pump) => pump.catch(the_error)))
  await remove(socket_of(display)).catch(the_error)
  await remove(lock_of(display)).catch(the_error)
}
const write_scratch = async (display, lines) => {
  const scratch = scratch_of(display)
  const raw = lines.map((entry) => `${entry.source}: ${entry.line}`).join('\n') + '\n'
  await writeFile(scratch, raw).catch(the_error)
  return scratch
}
export const main = async () => {
  const [, ...argv] = args()
  const { flags } = parse(argv)
  const budget = budget_of(flags)
  const color = flags.color === true
  const candidates = candidates_for(flags)
  const display = await find_display(candidates)
  if (display === null) {
    console.error(`noise: no free display in ${candidates.join('..')}`)
    return 1
  }
  const lines = []
  const child = spawn_server_process(display, await exe_path())
  const pumps = [collect_stream(child.stdout, 'server', lines), collect_stream(child.stderr, 'server', lines)]
  let booted = false
  let results = []
  try {
    const boot = await boot_and_run(display, child, lines)
    booted = boot.booted
    results = boot.results
  } finally {
    await cleanup_server(display, child, pumps)
  }
  if (!booted) {
    console.error(`noise: the server did not open ${socket_of(display)}`)
    console.error(lines.map((entry) => entry.line).slice(-20).join('\n') || '(no output)')
    return 1
  }
  const scratch = await write_scratch(display, lines)
  const report = build_report(lines, { display, budget, results, scratch })
  if (flags.json === true) console.log(JSON.stringify(report, null, 2))
  else print_report(report, color)
  return report.errors > budget ? 1 : 0
}
const code = await main()
if (code !== 0) throw `noise: exit ${code}`

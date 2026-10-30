// noise — boot a headless session and bucket every stderr line against a budget.

import { args } from 'rt:os'
import { readFile, writeFile, remove, stat, env } from 'rt:io'
import { Command } from 'rt:process'
import { parse } from './cli/args.js'
import { classify, BUCKETS } from './noise-patterns.js'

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

const the_error = (error) => error
const the_null = () => null

const HERE = new URL('.', import.meta.url).pathname
const SHARE = HERE.replace(/\/tools\/?$/, '')
const SERVER_ENTRY = `${SHARE}/src/main.js`
const NATIVE_DIR = `${SHARE}/native`

const socket_of = (display) => `/tmp/.X11-unix/X${display}`
const lock_of = (display) => `/tmp/.X${display}-lock`
const scratch_of = (display) => `/tmp/dominux-noise-${display}.log`

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const range = (min, max) => Array.from({ length: max - min + 1 }, (_, i) => min + i)

const stat_of = (path) => Promise.resolve().then(() => stat(path)).catch(the_error)
const exists = async (path) => !((await stat_of(path)) instanceof Error)

const exe_path = async () => {
  const maps = await readFile('/proc/self/maps', { encoding: 'utf8' }).catch(the_null)
  if (maps !== null) {
    for (const line of String(maps).split('\n')) {
      const match = /\s(\/[^\s]+)$/.exec(line)
      if (match !== null && /(^|\/)jsrex$/.test(match[1])) return match[1]
    }
  }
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
  for (const display of candidates) {
    if (await display_free(display)) return display
  }
  return null
}

const server_args = (display) => ['run', SERVER_ENTRY, '--', `:${display}`, '-noauth', '-headless']

const server_env = () => {
  const existing = env('LD_LIBRARY_PATH')
  return { LD_LIBRARY_PATH: existing ? `${NATIVE_DIR}:${existing}` : NATIVE_DIR }
}

const kill_quietly = (child, signal = 'SIGTERM') => {
  try { child.kill(signal) } catch {}
}

const collect_stream = async (stream, source, lines) => {
  if (stream === null) return
  for await (const line of stream.lines()) {
    if (line.trim().length === 0) continue
    lines.push({ source, line })
  }
}

const wait_for_socket = async (display, child) => {
  let exited = false
  child.status.then(() => { exited = true }, () => { exited = true })
  const deadline = Date.now() + SOCKET_WAIT_MS
  while (Date.now() < deadline) {
    if (await exists(socket_of(display))) return true
    if (exited) return false
    await sleep(SOCKET_POLL_MS)
  }
  return false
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

const run_client = async (client, display, lines) => {
  const child = new Command(client.name, {
    args: client.args,
    stdin: 'null',
    stdout: 'null',
    stderr: 'piped',
    env: { DISPLAY: `:${display}` },
  }).spawn()
  const stderr_promise = child.stderr === null ? Promise.resolve('') : child.stderr.text()
  const winner = await Promise.race([
    child.status.then((status) => ({ timedOut: false, status })),
    sleep(CLIENT_TIMEOUT_MS).then(() => ({ timedOut: true, status: null })),
  ])
  if (winner.timedOut) {
    kill_quietly(child, 'SIGTERM')
    await Promise.race([child.status.catch(the_error), sleep(1000)])
    kill_quietly(child, 'SIGKILL')
    await child.status.catch(the_error)
  }
  const err = await stderr_promise.catch(the_error)
  for (const line of String(err instanceof Error ? '' : err).split('\n')) {
    if (line.trim().length > 0) lines.push({ source: client.name, line })
  }
  return { name: client.name, skipped: false, timedOut: winner.timedOut, code: winner.status?.code ?? null }
}

const strip_ansi = (line) => line.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '')

const truncate = (text, width = EXEMPLAR_WIDTH) =>
  text.length <= width ? text : `${text.slice(0, width - 1)}…`

const build_report = (lines, context) => {
  const counts = new Map()
  const exemplars = new Map()
  let total = 0
  for (const { line } of lines) {
    const clean = strip_ansi(line).trim()
    if (clean.length === 0) continue
    const entry = classify(clean)
    counts.set(entry.id, (counts.get(entry.id) ?? 0) + 1)
    if (!exemplars.has(entry.id)) exemplars.set(entry.id, clean)
    total += 1
  }
  const buckets = BUCKETS.map((entry) => ({
    id: entry.id,
    owner: entry.owner,
    severity: entry.severity,
    count: counts.get(entry.id) ?? 0,
    exemplar: exemplars.get(entry.id) ?? '',
  }))
  buckets.sort((a, b) => (b.count - a.count) || a.id.localeCompare(b.id))
  const errors = buckets.reduce((sum, bucket) =>
    bucket.severity === 'error' ? sum + bucket.count : sum, 0)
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

const print_report = (report, color) => {
  const run = report.clients.filter((client) => !client.skipped)
  const skipped = report.clients.filter((client) => client.skipped)
  const timedOut = run.filter((client) => client.timedOut)
  console.log(`dominux noise :${report.display} — ${report.total} lines, ${report.errors} error(s), budget ${report.budget}`)
  console.log(`clients: ${run.length} run, ${skipped.length} skipped, ${timedOut.length} timed out`)
  const width = Math.max(...report.buckets.map((bucket) => bucket.id.length), 8)
  for (const bucket of report.buckets) {
    const exemplar = bucket.exemplar ? truncate(bucket.exemplar) : '—'
    console.log(paint(`${bucket.id.padEnd(width)} ${String(bucket.count).padStart(4)}  ${exemplar}`, bucket.severity, color))
  }
  const verdict = `verdict: ${report.verdict} — ${report.errors} error(s) vs budget ${report.budget}`
  console.log(paint(verdict, report.verdict === 'PASS' ? 'info' : 'error', color))
  console.log(`scratch log: ${report.scratch}`)
}

export const main = async () => {
  const [, ...argv] = args()
  const { flags } = parse(argv)
  const budget = Number.isFinite(Number(flags.budget)) ? Math.max(0, Math.floor(Number(flags.budget))) : 0
  const json = flags.json === true
  const color = flags.color === true
  const requested = Number(flags.display)
  const candidates = Number.isInteger(requested) && requested >= 0 ? [requested] : range(DISPLAY_MIN, DISPLAY_MAX)

  const display = await find_display(candidates)
  if (display === null) {
    console.error(`noise: no free display in ${candidates.join('..')}`)
    return 1
  }

  const exe = await exe_path()
  const lines = []
  const child = new Command(exe, {
    args: server_args(display),
    cwd: SHARE,
    env: server_env(),
    stdin: 'null',
    stdout: 'piped',
    stderr: 'piped',
  }).spawn()
  const pumps = [collect_stream(child.stdout, 'server', lines), collect_stream(child.stderr, 'server', lines)]

  let booted = false
  const results = []
  try {
    booted = await wait_for_socket(display, child)
    if (booted) {
      for (const client of CLIENTS) {
        if (!await which(client.name)) {
          results.push({ name: client.name, skipped: true, timedOut: false, code: null })
          continue
        }
        results.push(await run_client(client, display, lines))
      }
    }
  } finally {
    await stop_server(child)
    await Promise.all(pumps.map((pump) => pump.catch(the_error)))
    await remove(socket_of(display)).catch(the_error)
    await remove(lock_of(display)).catch(the_error)
  }

  if (!booted) {
    console.error(`noise: the server did not open ${socket_of(display)}`)
    console.error(lines.map((entry) => entry.line).slice(-20).join('\n') || '(no output)')
    return 1
  }

  const scratch = scratch_of(display)
  const raw = lines.map((entry) => `${entry.source}: ${entry.line}`).join('\n') + '\n'
  await writeFile(scratch, raw).catch(the_error)

  const report = build_report(lines, { display, budget, results, scratch })
  if (json) console.log(JSON.stringify(report, null, 2))
  else print_report(report, color)
  return report.errors > budget ? 1 : 0
}

const code = await main()
if (code !== 0) throw `noise: exit ${code}`

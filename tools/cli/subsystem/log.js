import { readFile } from 'rt:io'
import { run as spawn, run_inherit } from '../exec.js'
import { journalctl_argv } from '../../service/systemd.js'
import { unit_name as systemd_unit_name } from '../../service/delegate.js'
import { connect_control } from '../../../src/service/control.js'
import { tail as tail_file } from '../../../src/service/log.js'
import { scope_roots, service_log_file } from '../../../src/service/settings.js'
import { as_zero, attempt } from '../../../src/async.js'
import { attempt_null, print_json } from './common.js'
import { control_socket_of, entry_of, invoke_control, normalize_response } from './control.js'
const sleep_ms = (ms) => {
  const { promise, resolve } = Promise.withResolvers()
  setTimeout(resolve, ms)
  return promise
}
const log_path_of = (name, deps) => {
  if (typeof deps.log_path === 'string') return deps.log_path
  if (typeof deps.log_file === 'function') return deps.log_file(name)
  if (typeof deps.log_file === 'string') return deps.log_file
  const scope = deps.scope ?? 'session', runtime = typeof deps.runtime === 'string' ? deps.runtime : null
  const inferred = runtime !== null ? runtime.slice(runtime.lastIndexOf('/') + 1) : null
  const session_id = deps.session_id ?? deps.state?.session ?? inferred ?? deps.profile_name ?? 'default'
  const roots = deps.roots ??
    scope_roots({
      scope,
      session_id,
      home: deps.home,
      state: deps.state_dir,
      xdg_state_home: deps.xdg_state_home,
      xdg_runtime_dir: deps.xdg_runtime_dir,
      uid: deps.uid,
    })
  return service_log_file({ name }, roots)
}
const follow_log = async (path, deps) => {
  const signal = deps.signal ?? null
  let offset = await readFile(path).then((bytes) => bytes.length, as_zero)
  while (signal === null || signal.aborted !== true) {
    await sleep_ms(deps.follow_interval_ms ?? 250)
    if (signal !== null && signal.aborted === true) return 0
    const bytes = await attempt_null(() => readFile(path))
    if (bytes === null) continue
    if (bytes.length < offset) offset = 0
    if (bytes.length > offset) {
      const text = new TextDecoder().decode(bytes.subarray(offset))
      offset = bytes.length
      if (text !== '') console.log(text.endsWith('\n') ? text.slice(0, -1) : text)
    }
  }
  return 0
}
const journal_exit_code = (result) => {
  if (result.success === false || (Number.isInteger(result.code) && result.code !== 0)) {
    const detail = String(result.stderr ?? '').trim()
    if (detail !== '') console.error(`dominux: ${detail}`)
    return 1
  }
  return 0
}
const print_journal_result = (result) => {
  if (result === null || result === undefined) return 0
  if (result instanceof Error) {
    console.error(`dominux: journalctl failed: ${result.message}`)
    return 1
  }
  if (typeof result === 'string') {
    if (result !== '') console.log(result.replace(/\n$/, ''))
    return 0
  }
  const text = result.stdout ?? result.text ?? ''
  if (text !== '') console.log(String(text).replace(/\n$/, ''))
  return journal_exit_code(result)
}
const print_journal_json = (name, unit, argv, value) => {
  if (value instanceof Error) {
    console.error(`dominux: ${name}: ${value.message}`)
    return 1
  }
  print_json({ name, manager: 'systemd', unit, argv, result: value })
  return 0
}
const run_journalctl = async (name, scope, lines, follow, argv, deps, flags) => {
  if (typeof deps.journalctl === 'function') {
    const value = await attempt(() => deps.journalctl(argv, { name, scope, lines, follow }))
    if (flags.json === true) return print_journal_json(name, unit_of(name), argv, value)
    return print_journal_result(value)
  }
  if (follow) {
    const result = await attempt(() => (deps.run_inherit ?? run_inherit)(argv))
    if (result instanceof Error) {
      console.error(`dominux: ${name}: ${result.message}`)
      return 1
    }
    return result?.success === false ? 1 : 0
  }
  const result = await attempt(() =>
    (deps.run ?? spawn)(argv, { stdout: { encoding: 'utf8' }, stderr: { encoding: 'utf8' } })
  )
  return print_journal_result(result)
}
const unit_of = (name) => systemd_unit_name(name)
const journal_log_verb = async (name, definition, lines, flags, deps) => {
  const scope = definition.scope === 'system' ? 'system' : 'user'
  const follow = flags.f === true || flags.follow === true
  const args = ['-u', unit_of(name), '-n', String(lines), ...(follow ? ['-f'] : [])]
  const argv = journalctl_argv(scope, args, {
    root: deps.sys_root ?? deps.root,
    uid: deps.uid ?? deps.context?.uid,
    sudo: deps.sudo,
  })
  if (flags.dryRun === true) {
    ;(deps.print ?? console.log)(`would: ${argv.join(' ')}`)
    return 0
  }
  return run_journalctl(name, scope, lines, follow, argv, deps, flags)
}
const control_log = async (control, name, lines) => {
  if (typeof control.log === 'function') {
    return normalize_response(await attempt(() => control.log(name, { lines })), { id: 1 })
  }
  return normalize_response(await invoke_control(control, { id: 1, op: 'log', name, lines }), { id: 1 })
}
const log_via_socket = async (socket, name, lines, deps) => {
  const client = await connect_control(socket, deps.control_options ?? {})
  if (client instanceof Error) return client.code !== 'not-running' ? client : null
  try {
    const response = await client.request({ id: 1, op: 'log', name, lines }, { timeout_ms: 5000 })
    if (!(response instanceof Error) && response.ok === true) return { ok: true, result: response.result }
    if (!(response instanceof Error) && response.error?.code === 'unknown-unit') {
      console.error(`dominux: ${name}: ${response.error.message}`)
      return { ok: false, handled: true }
    }
    return null
  } finally {
    await client.close()
  }
}
const control_log_result = async (control, name, lines) => {
  const response = await control_log(control, name, lines)
  if (response instanceof Error) {
    console.error(`dominux: ${name}: ${response.message}`)
    return { error: 1 }
  }
  if (response.ok !== true) {
    console.error(`dominux: ${name}: ${response.error?.message ?? response.error?.code ?? 'failed'}`)
    return { error: 1 }
  }
  const value = response.result
  return {
    value: typeof value === 'string'
      ? { lines: value.split('\n'), path: null, text: value }
      : { lines: value?.lines ?? [], path: value?.path ?? null, text: value?.text ?? null },
  }
}
const socket_log_result = async (name, lines, deps) => {
  const socket = control_socket_of(deps)
  if (socket === null) return { value: null }
  const answered = await log_via_socket(socket, name, lines, deps)
  if (answered instanceof Error) {
    console.error(`dominux: ${answered.message}`)
    return { error: 1 }
  }
  if (answered?.handled === true) return { error: 1 }
  return { value: answered === null ? null : answered.result }
}
const has_control_log = (control) =>
  control &&
  (typeof control.log === 'function' || typeof control.request === 'function' || typeof control === 'function')
const control_log_source = async (deps, name, lines) => {
  const control = deps.control
  if (has_control_log(control)) return control_log_result(control, name, lines)
  return socket_log_result(name, lines, deps)
}
const print_log_result = (name, result, path, flags, deps) => {
  if (flags.json === true) print_json(result)
  else if (typeof result.text === 'string' && result.text !== '') {
    console.log(result.text.endsWith('\n') ? result.text.slice(0, -1) : result.text)
  } else if (Array.isArray(result.lines) && result.lines.length > 0) console.log(result.lines.join('\n'))
  return flags.f === true || flags.follow === true ? follow_log(path, deps) : 0
}
const tail_log = async (name, lines, flags, deps) => {
  const path = log_path_of(name, deps)
  const text = await attempt_null(() => (deps.tail ?? tail_file)(path, lines))
  if (text === null || text === undefined) {
    console.error(`dominux: no log for ${name} at ${path}`)
    return 1
  }
  flags.json === true
    ? print_json({ name, path, text, lines: text.split('\n') })
    : console.log(text.endsWith('\n') ? text.slice(0, -1) : text)
  return flags.f === true || flags.follow === true ? follow_log(path, deps) : 0
}
export const log_verb = async (names, flags, deps) => {
  const name = names[0]
  if (name === undefined) {
    console.error('dominux: subsystem log needs a service name')
    return 1
  }
  const parsed = Number.parseInt(String(flags.n ?? ''), 10)
  const lines = Number.isFinite(parsed) && parsed > 0 ? parsed : 20
  const entry = entry_of(name, deps), manager = entry?.manager ?? null
  if (manager === 'systemd') return journal_log_verb(name, entry.definition, lines, flags, deps)
  if (manager === 'host' || manager === 'in-server') {
    console.error(`dominux: ${name}: not-managable (managed by ${manager})`)
    return 1
  }
  const source = await control_log_source(deps, name, lines)
  if (source.error !== undefined) return source.error
  if (source.value === null) return tail_log(name, lines, flags, deps)
  const path = source.value.path ?? log_path_of(name, deps)
  return print_log_result(name, source.value, path, flags, deps)
}

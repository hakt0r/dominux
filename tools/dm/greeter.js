import { chmod, env, mkdir, readFile, stat } from 'rt:io'
import { createScreen, fit, padRight, paint, panel, truncate } from '../tui/ansi.js'
import { glyphs, palette, wordmark } from '../tui/theme.js'
import * as keys from '../tui/keys.js'
import { BUILTIN, DEFAULT_SESSION, profile_names } from '../session/profile.js'
import { session_runtime, session_runtime_root } from '../session/runtime.js'
import { KEYRING_SECRET_ENV, secret_path, write_secret } from '../session/keyring.js'
import { as_false, as_true, attempt, the_error, the_null } from '../../src/async.js'
import { find_user, human_users } from './users.js'
import { authority_entry, authority_path, dedicated_path, hex, hostname, new_cookie, write_authority } from './xauth.js'
import { is_tty, PREFIX, self_exe, terminal_size, TOOLS_ENTRY } from '../cli/paths.js'
import { run_as, run_inherit, run_trimmed } from '../cli/exec.js'
import { disable, status } from './manager.js'
import { pam_tty_of, seat_descriptor, seat_environment } from './seat.js'
const PAM_SERVICE = 'dominux'
const DEFAULT_PATH = '/usr/local/bin:/usr/bin:/bin'
const RUNTIME_ROOT = '/run/dominux'
const exists = (path) => Promise.resolve().then(() => stat(path)).then(as_true, as_false)
const shell_quote = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`
const shell_line = (argv) => argv.map(shell_quote).join(' ')
const runtime_argv = (exe) => (exe.split('/').pop() !== 'jsrex' ? [exe] : [exe, 'run', TOOLS_ENTRY, '--'])
export const command_prefix = async () => {
  const prefix = `${PREFIX}/bin/dominux`
  return await exists(prefix) ? [prefix] : runtime_argv(await self_exe())
}
const seat_env_argv = (seat) => [
  'env',
  `XDG_SEAT=${seat.id}`,
  ...(seat.vt === null ? [] : [`XDG_VTNR=${seat.vt}`]),
  `DOMINUX_VT_MODE=${seat.vtMode}`,
]
const session_tail = (prefix, profile, seat) => [
  ...prefix,
  'session',
  '--session',
  profile.name,
  ...(seat === null ? [] : ['--seat', seat.id]),
]
const session_argv = (prefix, profile, seat = null) => [
  ...seat_env_argv(seat ?? { id: 'seat0', vt: 1, vtMode: 'handover' }),
  ...session_tail(prefix, profile, seat),
]
const load_auth = () => import('rt:auth').catch(the_null)
const auth_usable = async (auth) =>
  auth !== null && await Promise.resolve().then(() => auth.available()).catch(as_false)
const default_seat = (display) => ({
  id: 'seat0',
  display,
  vt: 1,
  vtMode: 'handover',
  displayFile: null,
  sessionId: null,
})
const pam_env_for = (user, display, descriptor) => ({
  DOMINUX_PAM_SERVICE: PAM_SERVICE,
  DOMINUX_PAM_USER: user.name,
  DOMINUX_PAM_TTY: pam_tty_of(descriptor),
  DOMINUX_PAM_DISPLAY: `:${display}`,
})
const identity_env = (user) => ({
  HOME: user.home,
  USER: user.name,
  LOGNAME: user.name,
  SHELL: user.shell ?? '/bin/sh',
  PATH: DEFAULT_PATH,
})
const runtime_env = (user) => (Number.isInteger(user.uid) ? { XDG_RUNTIME_DIR: `/run/user/${user.uid}` } : {})
const profile_has_bus = (profile) => (BUILTIN[profile] ?? BUILTIN[DEFAULT_SESSION]).components.includes('dbus')
const bus_env = (user, display, seat, profile) => {
  if (!Number.isInteger(user.uid) || !profile_has_bus(profile)) return {}
  const runtime = session_runtime(session_runtime_root(`/run/user/${user.uid}`), profile, display, seat.id)
  return { DBUS_SESSION_BUS_ADDRESS: `unix:path=${runtime}/bus` }
}
export const session_environment = (user, display, authority, seat = null, profile = null) => {
  const descriptor = seat ?? default_seat(display)
  const chosen = profile ?? descriptor.profile ?? DEFAULT_SESSION
  return {
    DISPLAY: `:${display}`,
    ...pam_env_for(user, display, descriptor),
    ...identity_env(user),
    ...seat_environment(descriptor),
    ...runtime_env(user),
    ...bus_env(user, display, descriptor, chosen),
    ...(authority === null ? {} : { XAUTHORITY: authority }),
  }
}
const chown = async (user, path) => {
  if (!Number.isInteger(user.uid) || !Number.isInteger(user.gid)) return null
  return run_trimmed(['chown', `${user.uid}:${user.gid}`, path])
}
const authority_for = async (display) => authority_entry({ address: await hostname(), display, data: new_cookie() })
const prepare_root_authority = async (user, entry, seat) => {
  const root = seat?.authDir ?? RUNTIME_ROOT
  await mkdir(root).catch(the_error)
  await chmod(root, 0o711).catch(the_error)
  const path = dedicated_path(user.name, hex(new_cookie().subarray(0, 8)), root)
  const written = await write_authority(path, entry).catch(the_error)
  if (written instanceof Error) return written
  const owned = await chown(user, path)
  return owned === null ? new Error(`could not give ${path} to ${user.name}`) : path
}
const prepare_authority = async (user, display, as_root, seat = null) => {
  const entry = await authority_for(display)
  if (as_root) return prepare_root_authority(user, entry, seat)
  return write_authority(authority_path(user.home), entry).catch(the_error)
}
const handoff = async (screen, action) => {
  await keys.pause()
  screen.exit()
  const result = await attempt(action)
  screen.enter()
  await keys.resume()
  return result
}
const passwd_text = () => readFile('/etc/passwd', { encoding: 'utf8' }).catch(the_null)
const users = async () => {
  const text = await passwd_text()
  const parsed = text === null ? [] : human_users(text)
  return parsed.length === 0 ? [{ name: env('USER') ?? 'root', home: env('HOME') ?? '/' }] : parsed
}
const account_for = async (name) => {
  const text = await passwd_text()
  return text === null ? null : find_user(text, name)
}
const is_root = async () => (await run_trimmed(['id', '-u'])) === '0'
const items = (state) => [
  ...state.profiles.map((profile) => ({
    id: 'start',
    profile,
    label: `Start ${profile.label}`,
    hint: profile.description,
  })),
  {
    id: 'restore',
    label: 'Restore previous display manager',
    hint: 'Disable dominux-dm and re-enable the manager it replaced.',
  },
  { id: 'reboot', label: 'Reboot', hint: 'systemctl reboot.' },
  { id: 'poweroff', label: 'Power off', hint: 'systemctl poweroff.' },
]
const systemctl = async (verb) => run_inherit(['systemctl', verb])
const run_system = async (verb) => {
  await systemctl(verb)
  return true
}
const restore_manager = async (screen, state) => {
  const code = await handoff(screen, () => disable({ now: true }))
  state.status = code === 0 ? 'restore scheduled' : 'restore failed; see the journal'
  return code === 0
}
const ITEM_ACTIONS = Object.freeze({
  restore: restore_manager,
  reboot: () => run_system('reboot'),
  poweroff: () => run_system('poweroff'),
})
const activate = async (screen, state, item, render) => {
  if (item === undefined) return false
  if (item.id === 'start') return start(screen, state, item.profile, render)
  const action = ITEM_ACTIONS[item.id]
  return action === undefined ? false : action(screen, state)
}
const show_prompt = async (state, render, password) => {
  state.prompt = { label: `Password for ${state.user.name}`, masked: '•'.repeat(password.length) }
  await render()
}
const next_password = (key, password) => {
  if (key.type === 'enter') return { done: true, password }
  if (key.type === 'backspace') return { password: password.slice(0, -1) }
  if (key.type === 'char') return { password: password + key.char }
  return null
}
const prompt_password = async (state, render) => {
  let password = ''
  await show_prompt(state, render, password)
  while (true) {
    const key = await keys.next()
    if (key.type === 'escape' || key.type === 'interrupt') {
      state.prompt = null
      await render()
      return null
    }
    const next = next_password(key, password)
    if (next === null) continue
    password = next.password
    if (next.done === true) break
    await show_prompt(state, render, password)
  }
  const value = password
  state.prompt = null
  return value
}
const verify_password = (auth, state, password) =>
  attempt(() => auth.verify({ user: state.user.name, password, service: PAM_SERVICE }))
const failure_status = (result) => {
  const detail = result.message ?? result.name ?? 'authentication failed'
  return result.name === undefined || result.name === detail ? detail : `${detail} (${result.name})`
}
const authenticate = async (state, render, auth) => {
  while (true) {
    const password = await prompt_password(state, render)
    if (password === null) return { id: 'cancelled' }
    const result = await verify_password(auth, state, password)
    if (result instanceof Error) return { id: 'error', error: result }
    if (result.ok === true) return { id: 'ok', password }
    state.status = failure_status(result)
    await render()
  }
}
const status_of = (result) =>
  result instanceof Error
    ? `session failed: ${result.message}`
    : `session exited (${result.code ?? result.signal ?? 'unknown'})`
const run_session = async (screen, state, profile, { as_root, current }) => {
  const argv = session_argv(state.prefix, profile, state.seat)
  const command = as_root && state.user.name !== current ? ['su', '-l', state.user.name, '-c', shell_line(argv)] : argv
  state.status = status_of(await handoff(screen, () => run_inherit(command)))
  return false
}
const run_as_user = async (screen, state, profile, as_root, user) => {
  const authority = await prepare_authority(user, state.display, as_root, state.seat).catch(the_error)
  if (authority instanceof Error) console.error(`dominux: Xauthority: ${authority.message}`)
  const secret = secret_path(state.seat?.seatDir)
  const child_env = {
    ...session_environment(
      user,
      state.display,
      authority instanceof Error ? null : authority,
      state.seat,
      profile?.name,
    ),
    ...(secret === '' ? {} : { [KEYRING_SECRET_ENV]: secret }),
  }
  const shell_argv = session_tail(state.prefix, profile, state.seat)
  state.status = status_of(await handoff(screen, () => run_as(shell_argv, { env: child_env })))
  return false
}
const finish_start = async (screen, state, profile, { as_root, current }) => {
  const user = await account_for(state.user.name) ?? state.user
  if (as_root && Number.isInteger(user.uid) && Number.isInteger(user.gid)) {
    return run_as_user(screen, state, profile, true, user)
  }
  return as_root
    ? run_session(screen, state, profile, { as_root, current })
    : run_as_user(screen, state, profile, false, user)
}
const authenticate_or_fallback = async (screen, state, profile, render, context) => {
  const auth = await load_auth()
  if (!await auth_usable(auth)) return run_session(screen, state, profile, context)
  const checked = await authenticate(state, render, auth)
  if (checked.id === 'cancelled') {
    state.status = 'sign-in cancelled'
    await render()
    return false
  }
  if (checked.id === 'error') {
    state.status = `PAM unavailable: ${checked.error.message}; press a key for su`
    await render()
    await keys.next()
    return run_session(screen, state, profile, context)
  }
  const saved = await write_secret(secret_path(state.seat?.seatDir), checked.password)
  if (saved instanceof Error) console.error(`dominux: keyring secret: ${saved.message}`)
  checked.password = ''
  return finish_start(screen, state, profile, context)
}
const start = async (screen, state, profile, render) => {
  const current = env('USER') ?? ''
  const as_root = await is_root()
  if (!as_root && state.user.name !== current) {
    state.status = `cannot switch to ${state.user.name} without root`
    return false
  }
  return authenticate_or_fallback(screen, state, profile, render, { as_root, current })
}
const header = (state, width) => [
  wordmark(),
  paint(padRight(`display manager · ${state.user.name}`, width), { color: palette.dim }),
  '',
]
const width_of = (size) => Math.max(40, Math.min(Number(size.columns) || 80, 100))
const entry_line = (item, index, state, width) => {
  const active = index === state.cursor
  const row = `${active ? glyphs.marker : ' '} ${item.label}`
  return active
    ? paint(fit(row, width - 4), { color: palette.selectedText, background: palette.selection, bold: true })
    : paint(row, { color: palette.text })
}
const box_lines = (state, width, entries) =>
  panel({
    width,
    title: 'SESSION',
    lines: entries.map((item, index) => entry_line(item, index, state, width)),
    glyphs,
    border: palette.borderActive,
    titleColor: palette.violet,
  })
const prompt_lines = (state, width, detail) =>
  state.prompt === null ? [paint(detail, { color: palette.dim })] : [
    paint(truncate(state.prompt.label, width), { color: palette.text, bold: true }),
    paint(state.prompt.masked, { color: palette.violet }),
  ]
const footer = (state) =>
  paint(state.prompt === null ? '↑↓ move   ⏎ start   u user' : '⏎ sign in   Esc cancel', {
    color: palette.dim,
  })
const compose = (state, size) => {
  const width = width_of(size)
  const entries = items(state)
  const box = box_lines(state, width, entries)
  const detail = truncate(entries[state.cursor]?.hint ?? '', width)
  const status = state.status === '' ? '' : paint(truncate(state.status, width), { color: palette.warn })
  const lines = [
    ...header(state, width),
    ...box.map((line) => fit(line, width)),
    '',
    ...prompt_lines(state, width, detail),
    status,
    footer(state),
  ]
  return lines.map((line) => fit(line, width))
}
const move = (state, delta) => {
  const count = items(state).length
  state.cursor = (state.cursor + delta + count) % count
}
const cycle_user = (state) => {
  if (state.users.length <= 1) return
  state.userIndex = (state.userIndex + 1) % state.users.length
  state.user = state.users[state.userIndex]
}
const navigate = (state, key) => {
  if (key.type === 'up' || key.char === 'k') return move(state, -1)
  if (key.type === 'down' || key.char === 'j') return move(state, 1)
  if (key.char === 'u') return cycle_user(state)
}
const handle = async (screen, state, key, render) => {
  if (key.type === 'interrupt') return true
  if (key.type === 'enter') return activate(screen, state, items(state)[state.cursor], render)
  if (key.type === 'escape' || key.char === 'q') return false
  navigate(state, key)
  await render()
  return false
}
const loop = async (screen, state, render) => {
  while (true) if (await handle(screen, state, await keys.next(), render) === true) return 0
}
const plain = async () => {
  const info = await status()
  console.log(`dominux display manager — current: ${info.current ?? 'none'}`)
  for (const name of profile_names()) console.log(`  ${name.padEnd(10)} ${BUILTIN[name].description}`)
  console.log('  greeter    needs a tty; run `dominux dm greeter` on the VT')
  console.log('  restore    `dominux dm restore --now` switches back to the saved manager')
  return 0
}
const profiles = () => profile_names().map((name) => BUILTIN[name])
const initial_state = async (flags) => {
  const seat = seat_descriptor({ flags, env: { XDG_VTNR: env('XDG_VTNR') } })
  const listed = await users()
  return {
    profiles: profiles(),
    users: listed,
    userIndex: 0,
    user: listed[0],
    prefix: await command_prefix(),
    seat,
    display: seat.display,
    prompt: null,
    cursor: 0,
    status: '',
  }
}
const open_screen = async () => {
  const screen = createScreen()
  const opened = await keys.open().then(as_true, the_error)
  return opened instanceof Error ? null : screen
}
export const run = async (_argv, flags = {}) => {
  if (flags.list || !(await is_tty())) return plain()
  const state = await initial_state(flags)
  const screen = await open_screen()
  if (screen === null) return plain()
  screen.enter()
  try {
    const render = async () => screen.render(compose(state, await terminal_size()))
    await render()
    return await loop(screen, state, render)
  } finally {
    screen.exit()
    await keys.close()
  }
}

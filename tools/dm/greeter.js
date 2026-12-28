// greeter — the console face of `dominux dm`. It runs on the VT as root, asks
// which profile and user, authenticates through rt:auth when PAM is available
// and falls back to `su` when it is not.

import { readFile, env, stat, mkdir, chmod } from 'rt:io'
import { createScreen, fit, paint, panel, padRight, truncate } from '../tui/ansi.js'
import { glyphs, palette, wordmark } from '../tui/theme.js'
import * as keys from '../tui/keys.js'
import { BUILTIN, profile_names } from '../session/profile.js'
import { human_users, find_user } from './users.js'
import { authority_entry, authority_path, dedicated_path, hex, hostname, new_cookie, write_authority } from './xauth.js'
import { PREFIX, TOOLS_ENTRY, is_tty, self_exe, terminal_size } from '../cli/paths.js'
import { run_as, run_inherit, run_trimmed } from '../cli/exec.js'
import { disable, status } from './manager.js'
import { pam_tty_of, seat_descriptor, seat_environment } from './seat.js'

const PAM_SERVICE = 'dominux'
const DEFAULT_PATH = '/usr/local/bin:/usr/bin:/bin'
const RUNTIME_ROOT = '/run/dominux'

const the_error = (error) => error
const the_null = () => null
const as_false = () => false

const exists = (path) => Promise.resolve().then(() => stat(path)).then(() => true, () => false)

const shell_quote = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`
const shell_line = (argv) => argv.map(shell_quote).join(' ')

export const command_prefix = async () => {
  const prefix = `${PREFIX}/bin/dominux`
  if (await exists(prefix)) return [prefix]
  const exe = await self_exe()
  if (exe.split('/').pop() !== 'jsrex') return [exe]
  return [exe, 'run', TOOLS_ENTRY, '--']
}

const seat_env_argv = (seat) => [
  'env',
  `XDG_SEAT=${seat.id}`,
  ...(seat.vt === null ? [] : [`XDG_VTNR=${seat.vt}`]),
  `DOMINUX_VT_MODE=${seat.vtMode}`,
]

const session_argv = (prefix, profile, seat = null) => [
  ...seat_env_argv(seat ?? { id: 'seat0', vt: 1, vtMode: 'handover' }),
  ...prefix, 'session', '--session', profile.name,
  ...(seat === null ? [] : ['--seat', seat.id]),
]

const direct_argv = (prefix, profile, seat = null) => [
  ...prefix, 'session', '--session', profile.name,
  ...(seat === null ? [] : ['--seat', seat.id]),
]

const load_auth = () => import('rt:auth').catch(the_null)

const auth_usable = async (auth) =>
  auth !== null && await Promise.resolve().then(() => auth.available()).catch(as_false)

export const session_environment = (user, display, authority, seat = null) => {
  const descriptor = seat ?? { id: 'seat0', display, vt: 1, vtMode: 'handover', displayFile: null, sessionId: null }
  return {
    DISPLAY: `:${display}`,
    DOMINUX_PAM_SERVICE: PAM_SERVICE,
    DOMINUX_PAM_USER: user.name,
    DOMINUX_PAM_TTY: pam_tty_of(descriptor),
    DOMINUX_PAM_DISPLAY: `:${display}`,
    HOME: user.home,
    USER: user.name,
    LOGNAME: user.name,
    SHELL: user.shell ?? '/bin/sh',
    PATH: DEFAULT_PATH,
    ...seat_environment(descriptor),
    ...(Number.isInteger(user.uid) ? { XDG_RUNTIME_DIR: `/run/user/${user.uid}` } : {}),
    ...(authority === null ? {} : { XAUTHORITY: authority }),
  }
}

const chown = async (user, path) => {
  if (!Number.isInteger(user.uid) || !Number.isInteger(user.gid)) return null
  return run_trimmed(['chown', `${user.uid}:${user.gid}`, path])
}

const prepare_authority = async (user, display, as_root, seat = null) => {
  const entry = authority_entry({ address: await hostname(), display, data: new_cookie() })
  if (!as_root) return write_authority(authority_path(user.home), entry).catch(the_error)
  const root = seat?.authDir ?? RUNTIME_ROOT
  await mkdir(root).catch(the_error)
  await chmod(root, 0o711).catch(the_error)
  const path = dedicated_path(user.name, hex(new_cookie().subarray(0, 8)), root)
  const written = await write_authority(path, entry).catch(the_error)
  if (written instanceof Error) return written
  const owned = await chown(user, path)
  return owned === null ? new Error(`could not give ${path} to ${user.name}`) : path
}

const handoff = async (screen, action) => {
  await keys.pause()
  screen.exit()
  const result = await Promise.resolve().then(action).catch(the_error)
  screen.enter()
  await keys.resume()
  return result
}

const users = async () => {
  const text = await readFile('/etc/passwd', { encoding: 'utf8' }).catch(the_null)
  const parsed = text === null ? [] : human_users(text)
  return parsed.length === 0 ? [{ name: env('USER') ?? 'root', home: env('HOME') ?? '/' }] : parsed
}

const account_for = async (name) => {
  const text = await readFile('/etc/passwd', { encoding: 'utf8' }).catch(the_null)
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
  { id: 'console', label: 'Console login', hint: 'Isolate multi-user.target and drop to a text console.' },
  {
    id: 'restore',
    label: 'Restore previous display manager',
    hint: 'Disable dominux-dm and re-enable the manager it replaced.',
  },
  { id: 'reboot', label: 'Reboot', hint: 'systemctl reboot.' },
  { id: 'poweroff', label: 'Power off', hint: 'systemctl poweroff.' },
]

const systemctl = async (verb) => run_inherit(['systemctl', verb])

const activate = async (screen, state, item, render) => {
  if (item === undefined) return false
  switch (item.id) {
    case 'start': return start(screen, state, item.profile, render)
    case 'console': await systemctl('isolate multi-user.target'); return true
    case 'restore': {
      const code = await handoff(screen, () => disable({ now: true }))
      state.status = code === 0 ? 'restore scheduled' : 'restore failed; see the journal'
      return code === 0
    }
    case 'reboot': await systemctl('reboot'); return true
    case 'poweroff': await systemctl('poweroff'); return true
    default: return false
  }
}

const prompt_password = async (state, render) => {
  let password = ''
  const draw = async () => {
    state.prompt = { label: `Password for ${state.user.name}`, masked: '•'.repeat(password.length) }
    await render()
  }
  await draw()
  while (true) {
    const key = await keys.next()
    if (key.type === 'escape' || key.type === 'interrupt') {
      password = ''
      state.prompt = null
      await render()
      return null
    }
    if (key.type === 'enter') break
    if (key.type === 'backspace') password = password.slice(0, -1)
    else if (key.type === 'char') password += key.char
    else continue
    await draw()
  }
  const value = password
  password = ''
  state.prompt = null
  return value
}

const authenticate = async (state, render, auth) => {
  while (true) {
    let password = await prompt_password(state, render)
    if (password === null) return { id: 'cancelled' }
    const result = await Promise.resolve()
      .then(() => auth.verify({ user: state.user.name, password, service: PAM_SERVICE }))
      .catch(the_error)
    password = ''
    if (result instanceof Error) return { id: 'error', error: result }
    if (result.ok === true) return { id: 'ok' }
    const detail = result.message ?? result.name ?? 'authentication failed'
    state.status = result.name === undefined || result.name === detail ? detail : `${detail} (${result.name})`
    await render()
  }
}

const run_session = async (screen, state, profile, { as_root, current }) => {
  const argv = session_argv(state.prefix, profile, state.seat)
  const command = as_root && state.user.name !== current
    ? ['su', '-l', state.user.name, '-c', shell_line(argv)]
    : argv
  const result = await handoff(screen, () => run_inherit(command))
  state.status = result instanceof Error
    ? `session failed: ${result.message}`
    : `session exited (${result.code ?? result.signal ?? 'unknown'})`
  return false
}

const run_as_user = async (screen, state, profile, as_root, user) => {
  const authority = await prepare_authority(user, state.display, as_root, state.seat).catch(the_error)
  if (authority instanceof Error) console.error(`dominux: Xauthority: ${authority.message}`)
  const env = session_environment(user, state.display, authority instanceof Error ? null : authority, state.seat)
  const options = as_root ? { uid: user.uid, gid: user.gid, env } : { env }
  const result = await handoff(screen, () => run_as(direct_argv(state.prefix, profile, state.seat), options))
  state.status = result instanceof Error
    ? `session failed: ${result.message}`
    : `session exited (${result.code ?? result.signal ?? 'unknown'})`
  return false
}

const start = async (screen, state, profile, render) => {
  const current = env('USER') ?? ''
  const as_root = await is_root()
  if (!as_root && state.user.name !== current) {
    state.status = `cannot switch to ${state.user.name} without root`
    return false
  }
  const auth = await load_auth()
  if (!await auth_usable(auth)) return run_session(screen, state, profile, { as_root, current })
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
    return run_session(screen, state, profile, { as_root, current })
  }
  const account = await account_for(state.user.name)
  const user = account ?? state.user
  if (as_root && Number.isInteger(user.uid) && Number.isInteger(user.gid)) {
    return run_as_user(screen, state, profile, true, user)
  }
  if (!as_root) return run_as_user(screen, state, profile, false, user)
  return run_session(screen, state, profile, { as_root, current })
}

const header = (state, width) => [
  wordmark(),
  paint(padRight(`display manager · ${state.user.name}`, width), { color: palette.dim }),
  '',
]

const compose = (state, size) => {
  const width = Math.max(40, Math.min(Number(size.columns) || 80, 100))
  const lines = header(state, width)
  const body = items(state).map((item, index) => {
    const active = index === state.cursor
    const row = `${active ? glyphs.marker : ' '} ${item.label}`
    return active
      ? paint(fit(row, width - 4), { color: palette.selectedText, background: palette.selection, bold: true })
      : paint(row, { color: palette.text })
  })
  const box = panel({
    width,
    title: 'SESSION',
    lines: body,
    glyphs,
    border: palette.borderActive,
    titleColor: palette.violet,
  })
  const detail = truncate(items(state)[state.cursor]?.hint ?? '', width)
  const status = state.status === '' ? '' : paint(truncate(state.status, width), { color: palette.warn })
  const prompt = state.prompt === null
    ? [paint(detail, { color: palette.dim })]
    : [
        paint(truncate(state.prompt.label, width), { color: palette.text, bold: true }),
        paint(state.prompt.masked, { color: palette.violet }),
      ]
  const footer = paint(state.prompt === null ? '↑↓ move   ⏎ start   u user   q console' : '⏎ sign in   Esc cancel', { color: palette.dim })
  return [...lines, ...box.map((line) => fit(line, width)), '', ...prompt, status, footer]
    .map((line) => fit(line, width))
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

const handle = async (screen, state, key, render) => {
  if (key.type === 'interrupt') return true
  if (key.type === 'enter') return activate(screen, state, items(state)[state.cursor], render)
  if (key.type === 'escape' || key.char === 'q') return activate(screen, state, { id: 'console' })
  if (key.type === 'up' || key.char === 'k') move(state, -1)
  else if (key.type === 'down' || key.char === 'j') move(state, 1)
  else if (key.char === 'u') cycle_user(state)
  await render()
  return false
}

const loop = async (screen, state, render) => {
  while (true) {
    if (await handle(screen, state, await keys.next(), render) === true) return 0
  }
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

export const run = async (argv, flags = {}) => {
  if (flags.list || !(await is_tty())) return plain()
  const seat = seat_descriptor({ flags, env: { XDG_VTNR: env('XDG_VTNR') } })
  const state = {
    profiles: profiles(),
    users: await users(),
    userIndex: 0,
    user: null,
    prefix: await command_prefix(),
    seat,
    display: seat.display,
    prompt: null,
    cursor: 0,
    status: '',
  }
  state.user = state.users[0]
  const screen = createScreen()
  const opened = await keys.open().then(() => true, the_error)
  if (opened instanceof Error) return plain()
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

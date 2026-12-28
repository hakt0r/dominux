// session — unit tests for the env table, profiles, components, the plan and
// the generated i3/wallpaper assets.

import { test, assert } from 'test:runner'
import { readFile, writeFile, mkdir, remove } from 'rt:io'
import { SESSION_ENV, UNSET_ENV, build_env, env_prefix } from '../tools/session/env.js'
import { i3_config, i3_config_dir, i3_config_path, i3_argv, wm_basename } from '../tools/session/i3.js'
import { BUILTIN, normalize_profile, profile_names } from '../tools/session/profile.js'
import { MODES, COMPONENTS, component_env, package_manager, packages_for, resolve, resolve_all } from '../tools/session/components.js'
import { bar_argv, launcher_command, terminal_command, wm_command } from '../tools/session/plan.js'
import { wallpaper_command } from '../tools/session/wallpaper.js'
import { session_runtime, session_socket } from '../tools/session/runtime.js'
import { describe_status, pump, shell_command, spawn_shell } from '../tools/session/children.js'
import { ensure_wallpaper, wallpaper_file } from '../tools/session/assets.js'
import { normalize } from '../src/service/definition.js'
import { build_plan } from '../src/service/plan.js'
import { create_supervisor, result_code } from '../src/service/supervisor.js'

const keys = (rows) => rows.map((row) => row.key)
const context = (overrides = {}) => ({ binaries: new Set(), bundle: {}, sockets: new Set(), env: {}, nested: false, ...overrides })

await test('a simple child is exec-ed so SIGTERM reaches it, a compound one keeps the shell', () => {
  const env = { set: {}, unset: ['WAYLAND_DISPLAY'] }
  assert.equal(shell_command('dominux bar --display 1', env), 'exec env -u WAYLAND_DISPLAY dominux bar --display 1')
  assert.equal(shell_command('xterm', { set: {}, unset: [] }), 'exec xterm')
  assert.equal(shell_command('a && b', { set: {}, unset: [] }), 'a && b')
  assert.equal(shell_command('a | b', { set: {}, unset: [] }), 'a | b')
})

await test('the session env table sets every X11-backend switch', () => {
  const by_key = Object.fromEntries(SESSION_ENV.map((row) => [row.key, row.value]))
  assert.equal(by_key.XDG_SESSION_TYPE, 'x11')
  assert.equal(by_key.XDG_CURRENT_DESKTOP, 'dominux:GNOME')
  assert.equal(by_key.XDG_SESSION_DESKTOP, 'dominux')
  assert.equal(by_key.DESKTOP_SESSION, 'dominux')
  assert.equal(by_key.GDK_BACKEND, 'x11')
  assert.equal(by_key.QT_QPA_PLATFORM, 'xcb')
  assert.equal(by_key.SDL_VIDEODRIVER, 'x11')
  assert.equal(by_key.NO_AT_BRIDGE, '1')
  assert.equal(by_key.MOZ_ENABLE_WAYLAND, '0')
})

await test('the unset table drops the host Wayland and startup tokens', () => {
  assert.deepEqual(keys(UNSET_ENV), ['WAYLAND_DISPLAY', 'XDG_ACTIVATION_TOKEN', 'DESKTOP_STARTUP_ID', 'GDK_SCALE'])
  for (const row of UNSET_ENV) assert.ok(row.why.length > 0, `${row.key} documents why it is removed`)
})

await test('build_env overlays the dynamic display, runtime and socket', () => {
  const env = build_env({ display: 7, runtime: '/run/x', socket: '/run/x/i3/ipc-socket' })
  assert.equal(env.set.DISPLAY, ':7')
  assert.equal(env.set.XDG_RUNTIME_DIR, '/run/x')
  assert.equal(env.set.I3SOCK, '/run/x/i3/ipc-socket')
  assert.equal(env.set.XDG_SESSION_TYPE, 'x11')
  assert.deepEqual(env.unset, keys(UNSET_ENV))
})

await test('a nested session keeps the host runtime and only redirects I3SOCK', () => {
  const env = build_env({ display: 2, runtime: '/run/private', socket: '/run/private/i3/ipc-socket', nested: true, session: 'minimal' })
  assert.equal(env.set.XDG_RUNTIME_DIR, undefined)
  assert.equal(env.set.I3SOCK, '/run/private/i3/ipc-socket')
  assert.equal(env.set.DOMINUX_NESTED, '1')
  assert.equal(env.set.DOMINUX_SESSION, 'minimal')
})

await test('--inherit keeps the host runtime without claiming to be nested', () => {
  const env = build_env({ display: 3, runtime: '/r', socket: '/r/s', keepRuntime: true })
  assert.equal(env.set.XDG_RUNTIME_DIR, undefined)
  assert.equal(env.set.DOMINUX_NESTED, undefined)
})

await test('build_env merges component and profile env last', () => {
  const env = build_env({ display: 1, runtime: '/r', socket: '/r/s', extra: { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/r/bus' } })
  assert.equal(env.set.DBUS_SESSION_BUS_ADDRESS, 'unix:path=/r/bus')
})

await test('env_prefix deletes every unset key in one env call', () => {
  assert.equal(
    env_prefix(['WAYLAND_DISPLAY', 'DESKTOP_STARTUP_ID']),
    'env -u WAYLAND_DISPLAY -u DESKTOP_STARTUP_ID ',
  )
  assert.equal(env_prefix([]), '')
})

await test('the i3 config is themed, minimal and autostart-free', () => {
  const config = i3_config()
  const lines = config.split('\n')
  assert.ok(lines.includes('set $mod Mod4'), 'a sane mod key')
  assert.ok(lines.some((line) => line.startsWith('bindsym ')), 'default keybindings')
  assert.ok(!lines.includes('bar {'), 'i3bar is not started; the dominux bar is a dock window')
  assert.ok(!config.includes('status_command'), 'no i3status pipeline')
  assert.ok(!config.includes('gaps'), 'no gaps between windows')
  assert.ok(lines.includes('bindsym $mod+w layout tabbed'), 'layout bindings survive')
  assert.ok(lines.includes('bindsym $mod+h split h'), 'split bindings survive')
  assert.ok(!config.includes('--no-startup-id'), 'no startup-id autostart')
  assert.ok(!lines.some((line) => /^exec(\s|$)/.test(line)), 'no top-level autostart exec')
})

await test('the i3 config scales pixel metrics for a hidpi panel', () => {
  const config = i3_config({ dpi: 192 })
  const lines = config.split('\n')
  assert.ok(lines.includes('default_border pixel 4'), 'borders follow the dpi')
  assert.ok(lines.includes('default_floating_border pixel 4'), 'floating borders follow the dpi')
})

await test('the i3 config takes the resolved terminal and launcher', () => {
  const config = i3_config({ terminal: 'alacritty --config-file /t', launcher: 'rofi -show drun' })
  assert.ok(config.includes('bindsym $mod+Return exec alacritty --config-file /t'))
  assert.ok(config.includes('bindsym $mod+d exec rofi -show drun'))
})

await test('i3 paths stay compatible and become per-session', () => {
  assert.equal(i3_config_dir('/s'), '/s/i3')
  assert.equal(i3_config_path('/s'), '/s/i3/config')
  assert.equal(i3_config_dir('/s', 'minimal'), '/s/i3-minimal')
  assert.deepEqual(i3_argv(i3_config_path('/s')), ['i3', '-c', '/s/i3/config'])
})

await test('the bar is spawned on the session display', () => {
  assert.deepEqual(bar_argv(['dominux'], 1), ['dominux', 'bar', '--display', '1'])
  assert.deepEqual(bar_argv(['jsrex', 'run', '/s/tools/dominux.js'], ':7'), ['jsrex', 'run', '/s/tools/dominux.js', 'bar', '--display', ':7'])
})

await test('wm_basename reduces a path and arguments to the program name', () => {
  assert.equal(wm_basename('i3'), 'i3')
  assert.equal(wm_basename('/usr/bin/i3'), 'i3')
  assert.equal(wm_basename('i3 -c /x/config'), 'i3')
  assert.equal(wm_basename('sway'), 'sway')
})

await test('built-in profiles name the default dominux session', () => {
  assert.deepEqual(profile_names(), ['dominux', 'minimal', 'bare'])
  assert.equal(BUILTIN.dominux.wm, 'i3')
  assert.equal(BUILTIN.dominux.bar, true)
  assert.equal(BUILTIN.bare.bar, false)
  assert.ok(BUILTIN.dominux.components.includes('i3') === false, 'components are ids, not commands')
  assert.ok(BUILTIN.dominux.components.includes('wm'))
  assert.ok(BUILTIN.dominux.components.includes('secrets'))
})

await test('normalize_profile dedupes components and keeps apps as strings', () => {
  const profile = normalize_profile({ components: ['wm', 'wm', 'terminal'], apps: ['xterm', 3] }, 'minimal')
  assert.deepEqual(profile.components, ['wm', 'terminal'])
  assert.deepEqual(profile.apps, ['xterm', '3'])
  assert.equal(profile.name, 'minimal')
  assert.deepEqual(profile.services, {})
  const chosen = normalize_profile({ services: { dbus: 'builtin', audio: false, bad: 3 } }, 'minimal')
  assert.deepEqual(chosen.services, { dbus: 'builtin', audio: 'off' })
})

await test('a nested session inherits the host bus and sound server', () => {
  const dbus = resolve(COMPONENTS.dbus, context({
    nested: true,
    env: { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus' },
    binaries: new Set(['dbus-daemon']),
  }))
  const sound = resolve(COMPONENTS.sound, context({ nested: true, sockets: new Set(['pipewire-0']) }))
  assert.equal(dbus.mode, MODES.INHERIT)
  assert.equal(sound.mode, MODES.INHERIT)
})

await test('a full session prefers a system binary over a bundle', () => {
  const entry = resolve(COMPONENTS.wm, context({
    binaries: new Set(['i3']),
    bundle: { 'wm/i3': '/bundle/wm/i3' },
  }))
  assert.equal(entry.mode, MODES.SYSTEM)
  assert.equal(entry.binary, 'i3')
})

await test('--bundle prefers the drop-in and --inherit forces inheritance', () => {
  const bundled = resolve(COMPONENTS.terminal, context({
    binaries: new Set(['xterm']),
    bundle: { 'terminal/st': '/bundle/terminal/st' },
    prefer: 'bundle',
  }))
  const inherited = resolve(COMPONENTS.dbus, context({ prefer: 'inherit' }))
  assert.equal(bundled.mode, MODES.BUNDLE)
  assert.equal(bundled.binary, '/bundle/terminal/st')
  assert.equal(inherited.mode, MODES.INHERIT)
})

await test('a missing component is reported, not guessed', () => {
  const resolved = resolve_all(['wm', 'secrets'], context())
  assert.deepEqual(resolved.map((entry) => entry.mode), [MODES.MISSING, MODES.MISSING])
})

await test('an installed libexec binary resolves to its absolute path', () => {
  const entry = resolve(COMPONENTS.portal, context({ paths: new Set(['/usr/libexec/xdg-desktop-portal']) }))
  assert.equal(entry.mode, MODES.SYSTEM)
  assert.equal(entry.binary, '/usr/libexec/xdg-desktop-portal')
})

await test('a portal absent from PATH and libexec stays missing', () => {
  const entry = resolve(COMPONENTS.portal, context({ paths: new Set() }))
  assert.equal(entry.mode, MODES.MISSING)
  assert.equal(entry.binary, null)
})

await test('component_env only names what the session owns', () => {
  const env = component_env([
    { id: 'dbus', mode: MODES.SYSTEM },
    { id: 'sound', mode: MODES.INHERIT },
  ], '/run/dominux')
  assert.equal(env.DBUS_SESSION_BUS_ADDRESS, 'unix:path=/run/dominux/bus')
  assert.equal(env.PIPEWIRE_RUNTIME_DIR, undefined, 'an inherited sound server keeps its own socket')
})

await test('the plan builds launcher, terminal and wm commands from binaries', () => {
  const resolved = resolve_all(['wm', 'launcher', 'terminal'], context({ binaries: new Set(['i3', 'rofi', 'alacritty']) }))
  assert.equal(launcher_command(resolved, '/t'), 'rofi -config "/t/rofi.rasi" -show drun')
  assert.equal(
    launcher_command(resolved, '/t', ['/home/u/.local/bin/dominux']),
    '/home/u/.local/bin/dominux launcher',
    'a bundled launcher wins over rofi',
  )
  assert.equal(
    launcher_command(resolved, '/t', ['jsrex', 'run', '/share/dominux/tools/dominux.js']),
    'jsrex run /share/dominux/tools/dominux.js launcher',
    'a source checkout runs through the runtime',
  )
  assert.equal(launcher_command(resolved, '/t', ['/a b/dominux']), `'/a b/dominux' launcher`, 'paths are quoted')
  assert.ok(terminal_command(resolved, '/t').startsWith('alacritty --config-file "/t/alacritty.toml"'))
  assert.equal(wm_command({ wm: 'i3' }, '/s/i3/config'), 'i3 -c "/s/i3/config"')
  assert.equal(wm_command({ wm: 'none' }, '/s/i3/config'), null)
})

await test('package mappings follow the detected package manager', () => {
  assert.equal(package_manager(new Set(['pacman'])), 'arch')
  assert.equal(package_manager(new Set(['apt', 'dnf'])), 'debian')
  assert.ok(packages_for('wm', 'arch').includes('i3-wm'))
  assert.ok(packages_for('wm', 'fedora').includes('i3'))
})

await test('wallpaper commands cover scaling setters and the xsetroot fallback', () => {
  assert.deepEqual(wallpaper_command('feh', '/w.jpg'), ['feh', '--no-fehbg', '--bg-fill', '/w.jpg'])
  assert.deepEqual(wallpaper_command('xsetroot', '/w.jpg'), ['xsetroot', '-solid', '#08080f'])
  assert.equal(wallpaper_command('unknown', '/w.jpg'), null)
  assert.equal(wallpaper_command('feh', null), null, 'an image setter needs a bundled image')
})

await test('a session gets its own runtime directory per profile and display', () => {
  assert.equal(session_runtime('/state/runtime', 'dominux', 7), '/state/runtime/dominux-7')
  assert.notEqual(session_runtime('/state/runtime', 'dominux', 7), session_runtime('/state/runtime', 'dominux', 8))
  assert.equal(session_socket('/state/runtime/dominux-7'), '/state/runtime/dominux-7/i3/ipc-socket')
})

const supervisor_plan = (definitions, argv) => {
  const units = definitions.map((raw, index) => {
    const normalized = normalize(raw)
    assert.equal(normalized.ok, true)
    return { name: normalized.definition.name, definition: normalized.definition, argv: argv[index] }
  })
  const plan = build_plan(units, { known: definitions })
  assert.equal(plan.ok, true)
  return plan
}

const supervisor_roots = (label) => {
  const base = `/tmp/dominux-${label}-${Date.now()}-${Math.floor(Math.random() * 1000)}`
  return { base, roots: { scope: 'session', runtime: `${base}/run`, state: `${base}/state`, log: `${base}/log` } }
}

await test('a dying session daemon is restarted instead of ending the session', async () => {
  const { base, roots } = supervisor_roots('restart')
  try {
    const plan = supervisor_plan([
      { name: 'server', scope: 'session', kind: 'session', exec: { binary: '/bin/sh', args: ['-c', 'sleep 0.4; exit 3'] }, ready: 'immediate' },
      { name: 'sound', scope: 'session', kind: 'daemon', exec: { binary: '/bin/sh', args: ['-c', 'exit 7'] }, ready: 'immediate', backoff: { initialMs: 30, factor: 1, maxMs: 30 }, startLimit: { count: 2, intervalSec: 10 } },
    ], [['/bin/sh', '-c', 'sleep 0.4; exit 3'], ['/bin/sh', '-c', 'exit 7']])
    const supervisor = create_supervisor(plan, { roots, session_id: 'test', sweep: false })
    const result = await supervisor.run()
    assert.equal(result_code(result, false), 3, 'the fatal server status decides the session code')
    const sound = supervisor.records().sound
    assert.ok(sound.restarts >= 1, 'the daemon went through the restart path')
  } finally {
    await remove(base, { recursive: true })
  }
})

await test('a child exit reports its code and signal name', () => {
  assert.equal(describe_status({ code: 1, signal: null }), 'code=1 signal=none')
  assert.equal(describe_status({ code: null, signal: 'SIGSEGV' }), 'code=none signal=SIGSEGV')
})

await test('a child that ignores SIGTERM is killed so teardown stays bounded', async () => {
  const { base, roots } = supervisor_roots('stubborn')
  try {
    const plan = supervisor_plan([
      { name: 'server', scope: 'session', kind: 'session', exec: { binary: '/bin/sh', args: ['-c', 'sleep 0.2'] }, ready: 'immediate' },
      { name: 'stubborn', scope: 'session', kind: 'daemon', exec: { binary: '/bin/sh', args: ['-c', 'trap "" TERM; while :; do sleep 1; done'] }, ready: 'immediate', stopTimeoutSec: 0.4 },
    ], [['/bin/sh', '-c', 'sleep 0.2'], ['/bin/sh', '-c', 'trap "" TERM; while :; do sleep 1; done']])
    const started = Date.now()
    const supervisor = create_supervisor(plan, { roots, session_id: 'test', sweep: false })
    const result = await supervisor.run()
    assert.equal(result_code(result, false), 0, 'the fatal server status still decides the session code')
    assert.ok(Date.now() - started < 5000, 'teardown escalates to SIGKILL instead of waiting out TimeoutStopSec')
    assert.equal(supervisor.records().stubborn.exitSignal, 'SIGKILL', 'the child that ignores SIGTERM is killed')
  } finally {
    await remove(base, { recursive: true })
  }
})

const flaky_stream = () => {
  let attempts = 0
  return {
    attempts: () => attempts,
    lines: async function* () {
      attempts += 1
      if (attempts === 1) throw new Error('rt:process: operation timed out')
      yield 'still here'
    },
  }
}

await test('the log pump retries a timed-out read instead of dropping the pipe', async () => {
  const log = `/tmp/dominux-pump-${Date.now()}`
  const stream = flaky_stream()
  await pump(stream, log)
  assert.equal(await readFile(log, { encoding: 'utf8' }), 'still here\n')
  assert.equal(stream.attempts(), 2, 'the deadline is retried, not treated as EOF')
  await remove(log)
})

await test('the bundled wallpaper is the only wallpaper the session sets', async () => {
  const root = `/tmp/dominux-wallpaper-${Date.now()}`
  const share = `${root}/share`
  const cache = `${root}/cache`
  assert.equal(await wallpaper_file(cache, share), null, 'no generated fallback image')
  await mkdir(`${share}/contrib/wallpaper`)
  await writeFile(`${share}/contrib/wallpaper/dominux.jpg`, Uint8Array.from([1, 2, 3]))
  assert.equal(await wallpaper_file(cache, share), `${cache}/dominux.jpg`)
  const copied = await ensure_wallpaper(cache, share)
  assert.equal(copied, `${cache}/dominux.jpg`)
  assert.deepEqual([...(await readFile(copied))], [1, 2, 3])
  await remove(root, { recursive: true })
})

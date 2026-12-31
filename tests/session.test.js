// session — unit tests for the env table, profiles, components, the plan and
// the generated i3/wallpaper assets.

import { assert, test } from 'test:runner'
import { build_env, env_prefix, SESSION_ENV, UNSET_ENV } from '../tools/session/env.js'
import { i3_argv, i3_config, i3_config_dir, i3_config_path, wm_basename } from '../tools/session/i3.js'
import { BUILTIN, normalize_profile, profile_names } from '../tools/session/profile.js'
import { COMPONENTS, MODES, resolve } from '../tools/session/components.js'
import { bar_argv } from '../tools/session/plan.js'
import { session_runtime, session_runtime_root, session_socket } from '../tools/session/runtime.js'
import { shell_command } from '../tools/session/children.js'
import { context, keys } from './session-helpers.js'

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

await test('build_env overlays the dynamic display and socket and keeps the user runtime dir', () => {
  const runtime = session_runtime(session_runtime_root('/run/user/1000'), 'dominux', 7, 'seat0')
  const env = build_env({ display: 7, runtime, socket: session_socket(runtime), runtime_dir: '/run/user/1000' })
  assert.equal(env.set.DISPLAY, ':7')
  assert.equal(env.set.XDG_RUNTIME_DIR, '/run/user/1000')
  assert.notEqual(env.set.XDG_RUNTIME_DIR, runtime, 'the private runtime is not XDG_RUNTIME_DIR')
  assert.equal(env.set.I3SOCK, '/run/user/1000/dominux/sessions/dominux-seat0-7/i3/ipc-socket')
  assert.equal(env.set.XDG_SESSION_TYPE, 'x11')
  assert.deepEqual(env.unset, keys(UNSET_ENV))
})

await test('build_env derives the user runtime dir from a /run/user/<uid> private runtime', () => {
  const runtime = session_runtime(session_runtime_root('/run/user/1000'), 'dominux', 7)
  const env = build_env({ display: 7, runtime, socket: session_socket(runtime) })
  assert.equal(env.set.XDG_RUNTIME_DIR, '/run/user/1000')
})

await test('a full session puts its private runtime under the user runtime dir', () => {
  assert.equal(session_runtime_root('/run/user/1000'), '/run/user/1000/dominux/sessions')
  const runtime = session_runtime(session_runtime_root('/run/user/1000'), 'dominux', 1, 'seat0')
  assert.equal(runtime, '/run/user/1000/dominux/sessions/dominux-seat0-1')
})

await test('a nested session keeps the host runtime and only redirects I3SOCK', () => {
  const env = build_env({
    display: 2,
    runtime: '/run/private',
    socket: '/run/private/i3/ipc-socket',
    nested: true,
    session: 'minimal',
  })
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
  const env = build_env({
    display: 1,
    runtime: '/r',
    socket: '/r/s',
    extra: { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/r/bus' },
  })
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
  assert.deepEqual(bar_argv(['jsrex', 'run', '/s/tools/dominux.js'], ':7'), [
    'jsrex',
    'run',
    '/s/tools/dominux.js',
    'bar',
    '--display',
    ':7',
  ])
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
  const dbus = resolve(
    COMPONENTS.dbus,
    context({
      nested: true,
      env: { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus' },
      binaries: new Set(['dbus-daemon']),
    }),
  )
  const sound = resolve(COMPONENTS.sound, context({ nested: true, sockets: new Set(['pipewire-0']) }))
  assert.equal(dbus.mode, MODES.INHERIT)
  assert.equal(sound.mode, MODES.INHERIT)
})

await test('a full session prefers a system binary over a bundle', () => {
  const entry = resolve(
    COMPONENTS.wm,
    context({
      binaries: new Set(['i3']),
      bundle: { 'wm/i3': '/bundle/wm/i3' },
    }),
  )
  assert.equal(entry.mode, MODES.SYSTEM)
  assert.equal(entry.binary, 'i3')
})

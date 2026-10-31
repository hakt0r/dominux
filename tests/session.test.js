// session — unit tests for the env table, profiles, components, the plan and
// the generated i3/wallpaper assets.

import { test, assert } from 'test:runner'
import { readFile, writeFile, mkdir, remove } from 'rt:io'
import { SESSION_ENV, UNSET_ENV, build_env, env_prefix } from '../tools/session/env.js'
import { i3_config, i3_config_dir, i3_config_path, i3_argv, i3status_config, wm_basename } from '../tools/session/i3.js'
import { BUILTIN, normalize_profile, profile_names } from '../tools/session/profile.js'
import { MODES, COMPONENTS, component_env, package_manager, packages_for, resolve, resolve_all } from '../tools/session/components.js'
import { launcher_command, terminal_command, wm_command } from '../tools/session/plan.js'
import { wallpaper_ppm, wallpaper_command, WALLPAPER_WIDTH, WALLPAPER_HEIGHT } from '../tools/session/wallpaper.js'
import { session_runtime, session_socket } from '../tools/session/runtime.js'
import { spawn_shell, supervise } from '../tools/session/children.js'
import { ensure_wallpaper, wallpaper_file } from '../tools/session/assets.js'

const keys = (rows) => rows.map((row) => row.key)
const context = (overrides = {}) => ({ binaries: new Set(), bundle: {}, sockets: new Set(), env: {}, nested: false, ...overrides })
const top_level_bindings = (config) => config.split('\n')
  .filter((line) => line.startsWith('bindsym '))
  .map((line) => line.split(/\s+/).filter((part) => part !== '--release')[1])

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
  assert.ok(lines.includes('bar {'), 'a bar block')
  assert.ok(lines.includes('    status_command i3status'), 'the bar runs i3status')
  assert.ok(lines.includes('    colors {'), 'the bar is themed')
  assert.ok(lines.includes('    tray_output primary'), 'the bar hosts a tray')
  assert.ok(lines.includes('gaps inner 8'), 'the compositor gets spacing')
  assert.ok(!config.includes('--no-startup-id'), 'no startup-id autostart')
  assert.ok(!lines.some((line) => /^exec(\s|$)/.test(line)), 'no top-level autostart exec')
})

await test('the i3 config scales pixel metrics for a hidpi panel', () => {
  const config = i3_config({ dpi: 192 })
  const lines = config.split('\n')
  assert.ok(lines.includes('    height 48'), 'bar height follows the dpi')
  assert.ok(lines.includes('gaps inner 16'), 'gaps follow the dpi')
  assert.ok(lines.includes('default_border pixel 4'), 'borders follow the dpi')
  assert.ok(lines.includes('        background #12121d'), 'the bar has a real background')
})

await test('the i3 config takes the resolved terminal and launcher', () => {
  const config = i3_config({ terminal: 'alacritty --config-file /t', launcher: 'rofi -show drun' })
  assert.ok(config.includes('bindsym $mod+Return exec alacritty --config-file /t'))
  assert.ok(config.includes('bindsym $mod+d exec rofi -show drun'))
})

await test('the i3 config ports the vim-ish window bindings', () => {
  const lines = i3_config().split('\n')
  for (const binding of [
    'bindsym $mod+q kill',
    'bindsym --release $mod+Shift+q exec xkill',
    'bindsym $mod+Left focus left',
    'bindsym $mod+Down focus down',
    'bindsym $mod+Up focus up',
    'bindsym $mod+Right focus right',
    'bindsym $mod+Shift+Left move left',
    'bindsym $mod+Shift+Right move right',
    'bindsym $mod+h split h',
    'bindsym $mod+v split v',
    'bindsym $mod+s layout stacking',
    'bindsym $mod+w layout tabbed',
    'bindsym $mod+e layout toggle split',
    'bindsym $mod+Shift+f floating toggle',
    'bindsym $mod+space focus mode_toggle',
    'bindsym $mod+a focus parent',
    'bindsym $mod+Shift+c reload',
    'bindsym $mod+Shift+r restart',
  ]) assert.ok(lines.includes(binding), binding)
})

await test('the i3 config has a self-contained resize mode', () => {
  const lines = i3_config().split('\n')
  const start = lines.indexOf('mode "resize" {')
  const end = lines.indexOf('}', start)
  assert.ok(start >= 0 && end > start, 'a resize mode block')
  assert.ok(lines.includes('bindsym $mod+r mode "resize"'), 'mod+r enters resize')
  assert.ok(lines.slice(start, end).includes('    bindsym Left resize shrink width 10 px or 10 ppt'))
  assert.ok(lines.slice(start, end).includes('    bindsym Right resize grow width 10 px or 10 ppt'))
  assert.ok(lines.slice(start, end).includes('    bindsym Return mode "default"'))
  assert.ok(lines.slice(start, end).includes('    bindsym Escape mode "default"'))
  assert.ok(lines.slice(start, end).includes('    bindsym $mod+r mode "default"'), 'mod+r leaves resize')
})

await test('the i3 config binds ten workspaces with mod+0 for the tenth', () => {
  const lines = i3_config().split('\n')
  assert.ok(lines.includes('bindsym $mod+1 workspace number 1'))
  assert.ok(lines.includes('bindsym $mod+9 workspace number 9'))
  assert.ok(lines.includes('bindsym $mod+0 workspace number 10'))
  assert.ok(lines.includes('bindsym $mod+Shift+0 move container to workspace number 10'))
  assert.equal(lines.filter((line) => line.includes('workspace number')).length, 20, 'ten focus and ten move bindings')
})

await test('the generated bindings are unique at the top level', () => {
  const bindings = top_level_bindings(i3_config())
  assert.equal(new Set(bindings).size, bindings.length, 'no duplicate key binding')
})

await test('i3 paths stay compatible and become per-session', () => {
  assert.equal(i3_config_dir('/s'), '/s/i3')
  assert.equal(i3_config_path('/s'), '/s/i3/config')
  assert.equal(i3_config_dir('/s', 'minimal'), '/s/i3-minimal')
  assert.deepEqual(i3_argv(i3_config_path('/s')), ['i3', '-c', '/s/i3/config'])
})

await test('the i3status config uses the CI palette', () => {
  const config = i3status_config()
  assert.ok(config.includes('color_good = "#4ade80"'))
  assert.ok(config.includes('tztime local'))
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
  assert.ok(BUILTIN.dominux.components.includes('i3') === false, 'components are ids, not commands')
  assert.ok(BUILTIN.dominux.components.includes('wm'))
  assert.ok(BUILTIN.dominux.components.includes('secrets'))
})

await test('normalize_profile dedupes components and keeps apps as strings', () => {
  const profile = normalize_profile({ components: ['wm', 'wm', 'terminal'], apps: ['xterm', 3] }, 'minimal')
  assert.deepEqual(profile.components, ['wm', 'terminal'])
  assert.deepEqual(profile.apps, ['xterm', '3'])
  assert.equal(profile.name, 'minimal')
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
  assert.equal(launcher_command(resolved, '/t'), 'rofi -config "/t/rofi.rasi" -modi drun,run -show run')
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

await test('the wallpaper PPM is a plain 24-bit image', () => {
  const bytes = wallpaper_ppm()
  const header = new TextDecoder().decode(bytes.subarray(0, 16))
  assert.ok(header.startsWith(`P6\n${WALLPAPER_WIDTH} ${WALLPAPER_HEIGHT}\n255\n`))
  assert.equal(bytes.length, 15 + WALLPAPER_WIDTH * WALLPAPER_HEIGHT * 3)
  assert.deepEqual(wallpaper_ppm(), wallpaper_ppm(), 'generation is deterministic')
})

await test('wallpaper commands cover scaling setters and the xsetroot fallback', () => {
  assert.deepEqual(wallpaper_command('feh', '/w.ppm'), ['feh', '--no-fehbg', '--bg-fill', '/w.ppm'])
  assert.deepEqual(wallpaper_command('xsetroot', '/w.ppm'), ['xsetroot', '-solid', '#08080f'])
  assert.equal(wallpaper_command('unknown', '/w.ppm'), null)
})

await test('a session gets its own runtime directory per profile and display', () => {
  assert.equal(session_runtime('/state/runtime', 'dominux', 7), '/state/runtime/dominux-7')
  assert.notEqual(session_runtime('/state/runtime', 'dominux', 7), session_runtime('/state/runtime', 'dominux', 8))
  assert.equal(session_socket('/state/runtime/dominux-7'), '/state/runtime/dominux-7/i3/ipc-socket')
})

await test('a dying session daemon is restarted instead of ending the session', async () => {
  const env = { set: {}, unset: [] }
  const server = spawn_shell('sleep 0.3; exit 3', env)
  const daemon = spawn_shell('exit 7', env)
  const sound = { id: 'sound', child: daemon, fatal: false, respawn: () => spawn_shell('sleep 5', env), attempts: 0 }
  const code = await supervise([
    { id: 'server', child: server, fatal: true, respawn: null, attempts: 0 },
    sound,
  ], false)
  assert.equal(code, 3, 'the fatal server status decides the session code')
  assert.ok(sound.attempts >= 1, 'the daemon went through the restart path')
})

await test('a bundled wallpaper wins over the generated PPM', async () => {
  const root = `/tmp/dominux-wallpaper-${Date.now()}`
  const share = `${root}/share`
  const cache = `${root}/cache`
  assert.equal(await wallpaper_file(cache, share), `${cache}/wallpaper.ppm`)
  await mkdir(`${share}/contrib/wallpaper`)
  await writeFile(`${share}/contrib/wallpaper/dominux.jpg`, Uint8Array.from([1, 2, 3]))
  assert.equal(await wallpaper_file(cache, share), `${cache}/dominux.jpg`)
  const copied = await ensure_wallpaper(cache, share)
  assert.equal(copied, `${cache}/dominux.jpg`)
  assert.deepEqual([...(await readFile(copied))], [1, 2, 3])
  await remove(root, { recursive: true })
})

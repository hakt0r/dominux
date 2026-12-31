// session — unit tests for the env table, profiles, components, the plan and
// the generated i3/wallpaper assets.

import { assert, test } from 'test:runner'
import { mkdir, readFile, remove, writeFile } from 'rt:io'
import {
  component_env,
  COMPONENTS,
  MODES,
  package_manager,
  packages_for,
  resolve,
  resolve_all,
} from '../tools/session/components.js'
import { launcher_command, terminal_command, wm_command } from '../tools/session/plan.js'
import { wallpaper_command } from '../tools/session/wallpaper.js'
import { session_runtime, session_socket } from '../tools/session/runtime.js'
import { describe_status, pump } from '../tools/session/children.js'
import { ensure_wallpaper, wallpaper_file } from '../tools/session/assets.js'
import { create_supervisor, result_code } from '../src/service/supervisor.js'
import { context, flaky_stream, supervisor_plan, supervisor_roots } from './session-helpers.js'

await test('--bundle prefers the drop-in and --inherit forces inheritance', () => {
  const bundled = resolve(
    COMPONENTS.terminal,
    context({
      binaries: new Set(['xterm']),
      bundle: { 'terminal/st': '/bundle/terminal/st' },
      prefer: 'bundle',
    }),
  )
  const inherited = resolve(COMPONENTS.dbus, context({ prefer: 'inherit' }))
  assert.equal(bundled.mode, MODES.BUNDLE)
  assert.equal(bundled.binary, '/bundle/terminal/st')
  assert.equal(inherited.mode, MODES.INHERIT)
})

await test('a missing component is reported, not guessed', () => {
  const resolved = resolve_all(['wm', 'secrets'], context())
  assert.deepEqual(resolved.map((entry) => entry.mode), [MODES.MISSING, MODES.MISSING])
})

await test('the portal resolves builtin unless a system binary is requested', () => {
  const paid = context({ paths: new Set(['/usr/libexec/xdg-desktop-portal']) })
  assert.equal(resolve(COMPONENTS.portal, paid).mode, MODES.BUILTIN)
  const entry = resolve(COMPONENTS.portal, { ...paid, prefer: 'system' })
  assert.equal(entry.mode, MODES.SYSTEM)
  assert.equal(entry.binary, '/usr/libexec/xdg-desktop-portal')
})

await test('a system portal absent from PATH and libexec stays missing', () => {
  const entry = resolve(COMPONENTS.portal, context({ paths: new Set(), prefer: 'system' }))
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
  const resolved = resolve_all(
    ['wm', 'launcher', 'terminal'],
    context({ binaries: new Set(['i3', 'rofi', 'alacritty']) }),
  )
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

await test('a dying session daemon is restarted instead of ending the session', async () => {
  const { base, roots } = supervisor_roots('restart')
  try {
    const plan = supervisor_plan([
      {
        name: 'server',
        scope: 'session',
        kind: 'session',
        exec: { binary: '/bin/sh', args: ['-c', 'sleep 0.4; exit 3'] },
        ready: 'immediate',
      },
      {
        name: 'sound',
        scope: 'session',
        kind: 'daemon',
        exec: { binary: '/bin/sh', args: ['-c', 'exit 7'] },
        ready: 'immediate',
        backoff: { initialMs: 30, factor: 1, maxMs: 30 },
        startLimit: { count: 2, intervalSec: 10 },
      },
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
      {
        name: 'server',
        scope: 'session',
        kind: 'session',
        exec: { binary: '/bin/sh', args: ['-c', 'sleep 0.2'] },
        ready: 'immediate',
      },
      {
        name: 'stubborn',
        scope: 'session',
        kind: 'daemon',
        exec: { binary: '/bin/sh', args: ['-c', 'trap "" TERM; while :; do sleep 1; done'] },
        ready: 'immediate',
        stopTimeoutSec: 0.4,
      },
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

import { assert, test } from 'test:runner'
import { readFile } from 'rt:io'
import { render_definition } from '../tools/service/render.js'
import {
  render_main_service,
  render_session_target,
  render_update_service,
  render_update_timer,
} from '../tools/service/install.js'
import { unit_dir, unit_name, unit_path } from '../tools/service/systemd.js'
import { BY_NAME } from '../tools/service/catalog/index.js'
import { service_argv } from '../tools/service/exec.js'

const SYSTEMD = new URL('../systemd/', import.meta.url).pathname
const read_unit = (name) => readFile(`${SYSTEMD}${name}`, { encoding: 'utf8' })

const rendered = (name, options = {}) => {
  const result = render_definition(BY_NAME[name], options)
  assert.equal(result.ok, true, result.errors ? JSON.stringify(result.errors) : '')
  return result
}

await test('unit directories and names split user and system scopes', () => {
  assert.equal(unit_dir('user', { home: '/home/alice' }), '/home/alice/.config/systemd/user')
  assert.equal(unit_dir('user', { xdg_config_home: '/cfg' }), '/cfg/systemd/user')
  assert.equal(unit_dir('system', { root: '' }), '/etc/systemd/system')
  assert.equal(unit_dir('system', { root: '/tmp/root' }), '/tmp/root/etc/systemd/system')
  assert.equal(
    unit_path('dbus', 'user', 'service', { home: '/home/alice' }),
    '/home/alice/.config/systemd/user/dominux-dbus.service',
  )
  assert.equal(
    unit_path('dbus', 'user', 'socket', { home: '/home/alice' }),
    '/home/alice/.config/systemd/user/dominux-dbus.socket',
  )
  assert.equal(
    unit_path('dominux', 'user', 'service', { home: '/home/alice' }),
    '/home/alice/.config/systemd/user/dominux.service',
  )
  assert.equal(unit_name('dbus', 'service', { template: true }), 'dominux-dbus@.service')
  assert.equal(unit_name('dbus', 'socket', { template: true }), 'dominux-dbus@.socket')
})

await test('session templates use %i for instance names, session id and runtime', () => {
  const dbus = rendered('dbus', { template: true })
  assert.deepEqual(Object.keys(dbus.files), ['dominux-dbus@.service', 'dominux-dbus@.socket'])
  const service = dbus.service.split('\n')
  assert.ok(service.includes('Requires=dominux-dbus@%i.socket'))
  assert.ok(service.includes('After=dominux-dbus@%i.socket'))
  assert.ok(service.includes('Environment="DOMINUX_SESSION_ID=%i"'))
  assert.ok(service.includes('Environment="DOMINUX_RUNTIME_DIR=%t/dominux/sessions/%i"'))
  assert.ok(service.includes('Environment="DOMINUX_MANAGED_BY=systemd"'))
  assert.ok(service.includes('PartOf=dominux.service'))
  const socket = dbus.socket.split('\n')
  assert.ok(socket.includes('Before=dominux-dbus@%i.service'))
  assert.ok(socket.includes('ListenStream=%t/dominux/sessions/%i/bus'))
  const audio = rendered('audio', { template: true })
  assert.ok(audio.service.includes('Wants=dominux-dbus@%i.service'))
  const audio_after = audio.service.split('\n').find((line) => line.startsWith('After='))
  assert.ok(audio_after.includes('dominux-dbus@%i.service'))
  assert.ok(audio.socket.includes('ListenStream=%t/dominux/sessions/%i/pulse/native'))
})

await test('user and system snapshots match the canonical systemd copies', async () => {
  for (const name of ['dbus', 'audio', 'bluetooth', 'dbus-system', 'portal']) {
    const result = rendered(name)
    for (const [filename, text] of Object.entries(result.files)) {
      assert.equal(text, await read_unit(filename), `${filename} drifted from the renderer`)
    }
  }
  assert.equal(render_main_service(), await read_unit('dominux.service'))
  assert.equal(render_update_service(), await read_unit('dominux-update.service'))
  assert.equal(render_update_timer(), await read_unit('dominux-update.timer'))
  assert.equal(
    render_session_target([
      'dominux-dbus.socket',
      'dominux-audio.socket',
      'dominux-notify.socket',
      'dominux-sni.socket',
    ]),
    await read_unit('dominux-session.target'),
  )
})

await test('bluetooth system unit keeps capabilities, bounding set, dirs and limits in the snapshot', () => {
  const text = rendered('bluetooth').service
  assert.ok(text.includes('User=root'))
  assert.ok(text.includes('AmbientCapabilities=CAP_NET_ADMIN CAP_NET_RAW CAP_NET_BIND_SERVICE'))
  assert.ok(text.includes('CapabilityBoundingSet=CAP_NET_ADMIN CAP_NET_RAW CAP_NET_BIND_SERVICE'))
  assert.ok(text.includes('Slice=dominux-system.slice'))
  assert.ok(text.includes('RuntimeDirectory=dominux/bluetooth'))
  assert.ok(text.includes('StateDirectory=dominux/bluetooth'))
  assert.ok(text.includes('StartLimitIntervalSec=30s'))
  assert.ok(text.includes('StartLimitBurst=3'))
  assert.ok(text.includes('RestartSec=2s'))
  assert.ok(text.includes('WantedBy=multi-user.target'))
  assert.ok(!text.includes('PartOf=dominux.service'))
})

await test('dbus-system and audio snapshots keep their socket modes, dependencies and cgroup limits', () => {
  const system = rendered('dbus-system')
  assert.ok(system.service.includes('Type=notify'))
  assert.ok(system.service.includes('User=root'))
  assert.ok(system.service.includes('WantedBy=multi-user.target'))
  assert.ok(system.socket.includes('ListenStream=/run/dbus/system_bus_socket'))
  assert.ok(system.socket.includes('SocketMode=0666'))
  assert.ok(system.socket.includes('WantedBy=sockets.target'))
  const audio = rendered('audio')
  assert.ok(audio.service.includes('Wants=dominux-dbus.service'))
  const audio_after = audio.service.split('\n').find((line) => line.startsWith('After='))
  assert.ok(audio_after.includes('dominux-dbus.service'))
  assert.ok(audio.service.includes('TasksMax=256'))
  assert.ok(audio.service.includes('MemoryHigh=512M'))
  assert.ok(audio.service.includes('Environment="PULSE_RUNTIME_PATH=%t/dominux/pulse"'))
  assert.ok(audio.socket.includes('ListenStream=%t/dominux/pipewire-0'))
})

await test('the session unit is notify with delegation and the session target', () => {
  const main = render_main_service({ root: '/opt/dominux/current' })
  assert.ok(main.includes('Type=notify'))
  assert.ok(main.includes('Delegate=yes'))
  assert.ok(main.includes('Wants=dominux-session.target'))
  assert.ok(main.includes('Environment="DOMINUX_MANAGED_BY=systemd"'))
  assert.ok(main.includes('Environment="DOMINUX_ROOT=/opt/dominux/current"'))
  assert.ok(main.includes('ExecStart=/opt/dominux/current/bin/dominux session --service'))
  assert.ok(main.includes('EnvironmentFile=-%h/.config/dominux/env'))
  assert.ok(main.includes('Restart=on-failure'))
  assert.ok(main.includes('RestartSec=6s'))
  const target = render_session_target(['dominux-dbus.socket', 'dominux-audio.socket'])
  assert.ok(target.includes('Wants=dominux-dbus.socket dominux-audio.socket'))
})

await test('builtin render and compiled argv stay in agreement', async () => {
  const result = rendered('dbus', { root: '/opt/dominux' })
  assert.ok(result.service.includes('ExecStart=/opt/dominux/current/bin/dominux service exec dbus'))
  const compiled = await service_argv({ exec: { builtin: 'dbus' } }, {
    compiled: true,
    exe: '/opt/dominux/current/bin/dominux',
  })
  assert.deepEqual(compiled, ['/opt/dominux/current/bin/dominux', 'service', 'exec', 'dbus'])
  const source = await service_argv({ exec: { builtin: 'dbus' } }, {
    compiled: false,
    exe: '/usr/bin/jsrex',
    share: '/share/dominux',
  })
  assert.deepEqual(source, ['/usr/bin/jsrex', 'run', '/share/dominux/tools/dominux.js', 'service', 'exec', 'dbus'])
})

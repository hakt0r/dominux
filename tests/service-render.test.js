import { assert, test } from 'test:runner'
import { render_definition } from '../tools/service/render.js'
import { BY_NAME } from '../tools/service/catalog/index.js'
import { argv_for_exec, builtin_argv, service_argv } from '../tools/service/exec.js'
import { normalize } from '../src/service/definition.js'

const root = '/opt/dominux'

const rendered = (raw, options = {}) => {
  const result = render_definition(raw, { root, ...options })
  assert.equal(result.ok, true, result.errors ? JSON.stringify(result.errors) : '')
  return result
}

const lines = (text) => text.split('\n')

await test('dbus renders a notify service and a socket unit with the expected fields', () => {
  const result = rendered(BY_NAME.dbus)
  assert.deepEqual(Object.keys(result.files), ['dominux-dbus.service', 'dominux-dbus.socket'])
  const service = lines(result.service)
  assert.ok(service.includes('Type=notify'))
  assert.ok(service.includes('NotifyAccess=main'))
  assert.ok(service.includes('ExecStart=/opt/dominux/current/bin/dominux service exec dbus'))
  assert.ok(service.includes('Restart=on-failure'))
  assert.ok(service.includes('RestartSec=1s'))
  assert.ok(service.includes('StartLimitIntervalSec=10s'))
  assert.ok(service.includes('StartLimitBurst=5'))
  assert.ok(service.includes('Requires=dominux-dbus.socket'))
  assert.ok(service.includes('After=dominux-dbus.socket'))
  assert.ok(service.includes('PartOf=dominux.service'))
  assert.ok(service.includes('Slice=dominux.slice'))
  assert.ok(service.includes('Environment="DOMINUX_SERVICE=dbus"'))
  assert.ok(service.includes('Environment="DOMINUX_SCOPE=session"'))
  assert.ok(service.includes('Environment="DOMINUX_RUNTIME_DIR=%t/dominux"'))
  assert.ok(service.includes('Environment="DOMINUX_SERVICE_STATE_DIR=%S/dominux/dbus"'))
  assert.ok(service.includes('WantedBy=dominux-session.target'))
  const socket = lines(result.socket)
  assert.ok(socket.includes('Before=dominux-dbus.service'))
  assert.ok(socket.includes('ListenStream=%t/dominux/bus'))
  assert.ok(socket.includes('SocketMode=0600'))
  assert.ok(socket.includes('DirectoryMode=0700'))
  assert.ok(socket.includes('RemoveOnStop=yes'))
  assert.ok(socket.includes('Accept=no'))
  assert.ok(socket.includes('WantedBy=dominux-session.target'))
})

await test('audio renders both sockets, env expansion and cgroup limits', () => {
  const result = rendered(BY_NAME.audio)
  assert.ok(result.service.includes('Requires=dominux-audio.socket'))
  assert.ok(result.service.includes('Environment="PULSE_RUNTIME_PATH=%t/dominux/pulse"'))
  assert.ok(result.service.includes('Environment="PIPEWIRE_RUNTIME_DIR=%t/dominux"'))
  assert.ok(result.service.includes('TasksMax=256'))
  assert.ok(result.service.includes('MemoryHigh=512M'))
  assert.ok(result.service.includes('Slice=dominux.slice'))
  const socket = lines(result.socket)
  assert.ok(socket.includes('ListenStream=%t/dominux/pulse/native'))
  assert.ok(socket.includes('ListenStream=%t/dominux/pipewire-0'))
  assert.ok(socket.includes('SocketMode=0600'))
})

await test('bluetooth renders system capabilities, limits and scope differences', () => {
  const system = rendered(BY_NAME.bluetooth)
  assert.ok(system.service.includes('ExecStart=/opt/dominux/current/bin/dominux service exec bluetooth'))
  assert.ok(system.service.includes('AmbientCapabilities=CAP_NET_ADMIN CAP_NET_RAW CAP_NET_BIND_SERVICE'))
  assert.ok(system.service.includes('CapabilityBoundingSet=CAP_NET_ADMIN CAP_NET_RAW CAP_NET_BIND_SERVICE'))
  assert.ok(system.service.includes('User=root'))
  assert.ok(system.service.includes('Requires=dominux-dbus-system.service'))
  assert.ok(system.service.includes('After=dominux-dbus-system.service'))
  assert.ok(system.service.includes('Slice=dominux-system.slice'))
  assert.ok(system.service.includes('RuntimeDirectory=dominux/bluetooth'))
  assert.ok(system.service.includes('StateDirectory=dominux/bluetooth'))
  assert.ok(system.service.includes('StartLimitIntervalSec=30s'))
  assert.ok(system.service.includes('StartLimitBurst=3'))
  assert.ok(system.service.includes('RestartSec=2s'))
  assert.ok(system.service.includes('WantedBy=multi-user.target'))
  const user_raw = {
    ...BY_NAME.bluetooth,
    scope: 'user',
    user: undefined,
    capabilities: [],
    runtimeDir: 'bluetooth',
    stateDir: 'bluetooth',
  }
  assert.equal(normalize(user_raw).ok, true)
  const user = rendered(user_raw)
  assert.ok(user.service.includes('PartOf=dominux.service'))
  assert.ok(user.service.includes('WantedBy=dominux-session.target'))
  assert.ok(user.service.includes('Slice=dominux.slice'))
  assert.ok(!user.service.includes('AmbientCapabilities='))
  assert.ok(!user.service.includes('User='))
})

await test('dbus-system renders a 0666 notify socket in the system scope', () => {
  const result = rendered(BY_NAME['dbus-system'])
  assert.ok(result.service.includes('Type=notify'))
  assert.ok(result.service.includes('ExecStart=/opt/dominux/current/bin/dominux service exec dbus'))
  assert.ok(result.service.includes('User=root'))
  assert.ok(result.service.includes('Slice=dominux-system.slice'))
  assert.ok(result.service.includes('WantedBy=multi-user.target'))
  const socket = lines(result.socket)
  assert.ok(socket.includes('ListenStream=/run/dbus/system_bus_socket'))
  assert.ok(socket.includes('SocketMode=0666'))
  assert.ok(socket.includes('WantedBy=sockets.target'))
})

await test('environment values are quoted and escaped', () => {
  const raw = {
    name: 'quote',
    description: 'quote test',
    scope: 'session',
    exec: { binary: '/bin/true', args: ['a b', 'x"y'] },
    env: { QUOTED: 'a"b\\c', MULTI: 'line1\nline2' },
    ready: 'immediate',
    restart: 'no',
  }
  const result = rendered(raw)
  assert.ok(result.service.includes('ExecStart=/bin/true "a b" "x\\"y"'))
  assert.ok(result.service.includes('Environment="QUOTED=a\\"b\\\\c"'))
  assert.ok(result.service.includes('Environment="MULTI=line1 line2"'))
})

await test('exec argv is built for compiled and source checkouts without a shell', async () => {
  const compiled = await service_argv({ exec: { builtin: 'dbus' } }, {
    compiled: true,
    exe: '/opt/dominux/current/bin/dominux',
  })
  assert.deepEqual(compiled, ['/opt/dominux/current/bin/dominux', 'service', 'exec', 'dbus'])
  const dev = await service_argv({ exec: { builtin: 'audio' } }, {
    compiled: false,
    exe: '/usr/bin/jsrex',
    share: '/share/dominux',
  })
  assert.deepEqual(dev, ['/usr/bin/jsrex', 'run', '/share/dominux/tools/dominux.js', 'service', 'exec', 'audio'])
  assert.deepEqual(builtin_argv('notify', { compiled: true, exe: 'dominux' }), ['dominux', 'service', 'exec', 'notify'])
  assert.deepEqual(await argv_for_exec({ binary: 'dbus-daemon', args: ['--session'] }), ['dbus-daemon', '--session'])
  assert.equal(await argv_for_exec(null), null)
})

// doctor-features — audio, bluetooth, tray, wayland, mesh, multiseat rows.
import { assert, test } from 'test:runner'
import { chmod, mkdir, remove, writeFile } from 'rt:io'
import { CATALOG } from '../tools/service/catalog/index.js'
import { encode_token } from '../src/mesh/config.js'
import {
  audio_a2dp_check,
  audio_backend_check,
  audio_service_check,
  bluetooth_audio_check,
  bluetooth_m6_check,
  legacy_deps_check,
  mesh_policy_check,
  seat_auth_check,
  seat_config_check,
  seat_devices_check,
  seat_leases_check,
  seat_logind_check,
  tray_services_check,
  vendor_rung_check,
  wayland_host_check,
  wayland_policy_check,
  x11_bind_check,
} from '../tools/cli/doctor.js'
import { cleanup, encoder, roots, serial, STRONG, temp_root, touch, WEAK } from './doctor-features-helpers.js'
await test('audio-backend reports engine, native lib, ALSA, kernel sound and devices', async () => {
  const root = await temp_root()
  await touch(`${root}/libdominux-audio.so.1`)
  const ok = await audio_backend_check({
    dir: root,
    sys_libs: ['libasound.so.2'],
    kernel_sound: true,
    device_state: 'ok',
    environment: { DOMINUX_AUDIO_ENGINE: 'native' },
  })
  assert.equal(ok.name, 'audio-backend')
  assert.equal(ok.ok, true)
  assert.ok(ok.detail.includes('engine=native'))
  assert.ok(ok.detail.includes('alsa=present'))
  assert.ok(ok.detail.includes('kernel-sound=present'))
  assert.ok(ok.detail.includes('devices=ok'))

  const degraded = await audio_backend_check({
    dir: `${root}/empty`,
    sys_libs: [],
    kernel_sound: false,
    device_state: 'missing',
    environment: { DOMINUX_AUDIO_ENGINE: 'fake' },
  })
  assert.equal(degraded.ok, true)
  assert.ok(degraded.detail.includes('engine=fake'))
  assert.ok(degraded.detail.includes('lib=missing'))
  assert.ok(degraded.detail.includes('null backend'))
  assert.ok(degraded.detail.includes('kernel-sound=missing'))

  const denied = await audio_backend_check({ device_state: 'denied' })
  assert.equal(denied.ok, false)
  assert.ok(denied.hint.includes('audio group'))
  await cleanup()
})
await test('audio service and A2DP rows reflect config and system bus presence', async () => {
  const service = await audio_service_check({
    config: { protocols: { pulse: true, pipewire: false } },
    system_bus: false,
  })
  assert.equal(service.name, 'audio-service')
  assert.equal(service.ok, true)
  assert.ok(service.detail.includes('protocols=pulse'))
  assert.ok(service.detail.includes('bluez-bus=absent'))

  const bad = await audio_service_check({ config: { sample_rate: 1 } })
  assert.equal(bad.ok, false)
  assert.ok(bad.detail.includes('sample_rate'))

  const a2dp = await audio_a2dp_check({
    config: { bt_a2dp: false, bt_prefer_default: false },
    system_bus: true,
  })
  assert.equal(a2dp.ok, true)
  assert.ok(a2dp.detail.includes('bt_a2dp=off'))
  assert.ok(a2dp.detail.includes('endpoints=none'))
  await cleanup()
})
await test('bluetooth rows report mgmt/native, adapters, bluez bus and A2DP audio', async () => {
  const root = await temp_root()
  await mkdir(`${root}/devices/hci0`)
  await touch(`${root}/libdominux-bt.so.1`)
  await touch(`${root}/vhci`)
  const row = await bluetooth_m6_check({
    environment: { DOMINUX_BT_HFP: '1' },
    catalog: CATALOG,
    device_dir: `${root}/devices`,
    system_bus: true,
    dir: root,
    vhci: `${root}/vhci`,
  })
  assert.equal(row.name, 'bluetooth-m6')
  assert.equal(row.ok, true)
  assert.ok(row.detail.includes('HFP=on'))
  assert.ok(row.detail.includes('OBEX=off'))
  assert.ok(row.detail.includes('adapters=1'))
  assert.ok(row.detail.includes('mgmt=native'))
  assert.ok(row.detail.includes('bluez-bus=present'))
  assert.ok(row.detail.includes('vhci=present'))

  const missing = await bluetooth_m6_check({ catalog: [], device_dir: `${root}/devices` })
  assert.equal(missing.ok, false)
  assert.ok(missing.detail.includes('catalog'))

  const audio = await bluetooth_audio_check({
    config: { bt_a2dp: true, bt_prefer_default: true },
    system_bus: false,
  })
  assert.equal(audio.name, 'bluetooth-audio')
  assert.equal(audio.ok, true)
  assert.ok(audio.detail.includes('a2dp=on'))
  assert.ok(audio.detail.includes('/org/dominux/audio/a2dp/source'))
  assert.ok(audio.detail.includes('bluez-bus=absent'))
  await cleanup()
})
await test('tray-services checks notify/sni catalog, control sockets, bar dock and icon/popup libs', async () => {
  const root = await temp_root()
  await touch(`${root}/libdominux-popup.so.1`)
  await touch(`${root}/libdominux-icon.so.1`)
  const ok = await tray_services_check({
    runtime: '/run/x',
    dir: root,
    socket_probe: (path) => path.endsWith('/sni/control') ? 'live' : 'absent',
  })
  assert.equal(ok.name, 'tray-services')
  assert.equal(ok.ok, true)
  assert.ok(ok.detail.includes('mode=service'))
  assert.ok(ok.detail.includes('sni:live'))
  assert.ok(ok.detail.includes('notify:absent'))
  assert.ok(ok.detail.includes('xembed=bar'))
  assert.ok(ok.detail.includes('popup=present'))
  assert.ok(ok.detail.includes('icon=present'))

  const conflict = await tray_services_check({
    runtime: '/run/x',
    socket_probe: (path) => path.endsWith('/sni/control') ? 'conflict' : 'absent',
  })
  assert.equal(conflict.ok, false)
  assert.ok(conflict.detail.includes('sni control socket conflicts'))

  const missing = await tray_services_check({ catalog: CATALOG.filter((entry) => entry.name !== 'notify') })
  assert.equal(missing.ok, false)
  assert.ok(missing.detail.includes('notify catalog builtin worker missing'))
  await cleanup()
})
await test('wayland-host and vendor-rung report the native lib, socket and vendored wayland+libffi', async () => {
  const root = await temp_root()
  for (const name of ['wayland', 'libffi']) {
    await mkdir(`${root}/vendor/${name}`)
    await touch(`${root}/vendor/${name}/LICENSE`, 'MIT')
    await touch(`${root}/vendor/${name}/SOURCE`, name)
  }
  await writeFile(
    `${root}/vendor/manifest.json`,
    encoder.encode(JSON.stringify({
      version: 1,
      vendors: [
        { name: 'wayland', version: '1.26.0', license: 'MIT', linkage: 'static' },
        { name: 'libffi', version: '3.4.6', license: 'MIT', linkage: 'static' },
      ],
    })),
  )
  await touch(`${root}/libdominux-wl.so.1`)
  const vendor = await vendor_rung_check({
    dir: root,
    run: async () => ({ success: true, stdout: ' 0x1 (NEEDED) Shared library: [libc.so.6]\n' }),
  })
  assert.equal(vendor.name, 'vendor-rung')
  assert.equal(vendor.ok, true)
  assert.ok(vendor.detail.includes('wayland+libffi static'))

  const host = await wayland_host_check({
    dir: root,
    vendor,
    config: { display: 1 },
    environment: { XDG_RUNTIME_DIR: '/run/user/1' },
    socket_state: 'absent',
  })
  assert.equal(host.name, 'wayland-host')
  assert.equal(host.ok, true)
  assert.ok(host.detail.includes('lib=present'))
  assert.ok(host.detail.includes('host=opt-in'))
  assert.ok(host.detail.includes('socket=absent'))
  assert.ok(host.detail.includes('/run/user/1/dominux-1-wayland'))
  assert.ok(host.detail.includes('vendored=wayland+libffi static'))

  const enabled_missing = await wayland_host_check({
    dir: `${root}/empty`,
    vendor,
    config: { wayland: true },
    socket_state: 'absent',
  })
  assert.equal(enabled_missing.ok, false)
  assert.ok(enabled_missing.detail.includes('missing while wayland is enabled'))

  const conflict = await wayland_host_check({ dir: root, vendor, config: {}, socket_state: 'conflict' })
  assert.equal(conflict.ok, false)
  assert.ok(conflict.detail.includes('not a unix socket'))
  await cleanup()
})
await test('wayland-policy reports config gates', async () => {
  const row = await wayland_policy_check({ config: {} })
  assert.equal(row.name, 'wayland-policy')
  assert.ok(row.detail.includes('capture:on'))
  assert.ok(row.detail.includes('screencopy:off'))
  assert.ok(row.detail.includes('layer-shell:off'))
})
await test('mesh-policy checks config mode, weak tokens, control/state and bind/auth policy', async () => {
  const root = await temp_root()
  const path = `${root}/mesh.json`
  const state_dir = `${root}/state`
  await mkdir(state_dir)
  await chmod(state_dir, 0o700)
  const write_config = async (overrides = {}) => {
    await writeFile(
      path,
      encoder.encode(JSON.stringify({
        id: 'desktop-a',
        listen: '127.0.0.1:7444',
        auth: 'cookie',
        peers: { laptop: { address: '100.64.0.3:7444', token: STRONG } },
        ...overrides,
      })),
    )
    await chmod(path, 0o600)
  }
  const probe = (overrides = {}) =>
    mesh_policy_check({
      path,
      env: {},
      runtime: `${root}/run`,
      state_dir,
      control_state: 'live',
      control_mode: 0o600,
      ...overrides,
    })

  await write_config()
  const ok = await probe()
  assert.equal(ok.name, 'mesh-policy')
  assert.equal(ok.ok, true)
  assert.ok(ok.detail.includes('listen=127.0.0.1:7444'))
  assert.ok(ok.detail.includes('trust=loopback'))
  assert.ok(ok.detail.includes('peers=1'))
  assert.ok(ok.detail.includes('config=0600'))
  assert.ok(ok.detail.includes('control=live'))
  assert.ok(ok.detail.includes('state=present'))

  await write_config({ peers: { laptop: { address: '100.64.0.3:7444', token: WEAK } } })
  const weak = await probe()
  assert.equal(weak.ok, false)
  assert.ok(weak.detail.includes('weak token for peer laptop'))

  await write_config()
  await chmod(path, 0o644)
  const mode = await probe()
  assert.equal(mode.ok, false)
  assert.ok(mode.detail.includes('is not 0600'))

  await write_config({ listen: '100.64.0.1:7444', auth: 'none' })
  const noauth = await probe()
  assert.equal(noauth.ok, false)
  assert.ok(noauth.detail.includes('requires cookie auth'))

  await write_config({ listen: '127.0.0.1:7444', bind_host: '100.64.0.1', auth: 'cookie' })
  const network = await probe()
  assert.equal(network.ok, true)
  assert.ok(network.detail.includes('listen=100.64.0.1:7444'))
  assert.ok(network.detail.includes('trust=network'))
  assert.ok(network.detail.includes('WireGuard'))

  await write_config()
  const bad_control = await probe({ control_mode: 0o644 })
  assert.equal(bad_control.ok, false)
  assert.ok(bad_control.detail.includes('mode 644 is not 0600'))

  await chmod(state_dir, 0o755)
  const bad_state = await probe()
  assert.equal(bad_state.ok, false)
  assert.ok(bad_state.detail.includes('is not 0700'))

  const missing = await mesh_policy_check({
    path: `${root}/missing.json`,
    env: {},
    control_state: 'absent',
    state_dir,
  })
  assert.equal(missing.ok, true)
  assert.ok(missing.detail.includes('no mesh config'))
  assert.ok(missing.detail.includes('control=absent'))
  await cleanup()
})
await test('x11-bind checks loopback, wildcard, -noauth, Xauthority and xhost access control', async () => {
  const root = await temp_root()
  const auth = `${root}/Xauthority`
  await touch(auth)
  const unix = await x11_bind_check({ config: {}, session: { noauth: false } })
  assert.equal(unix.name, 'x11-bind')
  assert.equal(unix.ok, true)
  assert.ok(unix.detail.includes('unix only'))

  const local = await x11_bind_check({
    config: { listen: ['tcp'], listenHost: '127.0.0.1' },
    session: { noauth: true },
  })
  assert.equal(local.ok, true)
  assert.ok(local.detail.includes('(loopback)'))
  assert.ok(local.detail.includes('auth=none'))
  assert.ok(local.detail.includes('xhost=closed'))
  assert.ok(local.detail.includes('local testing'))

  const noauth = await x11_bind_check({
    config: { listen: ['tcp'], listenHost: '100.64.0.1', authFile: auth },
    session: { noauth: true },
  })
  assert.equal(noauth.ok, false)
  assert.ok(noauth.detail.includes('MIT-MAGIC-COOKIE-1'))

  const remote = await x11_bind_check({
    config: { listen: ['tcp'], listenHost: '100.64.0.1', authFile: auth },
    session: { noauth: false },
  })
  assert.equal(remote.ok, true)
  assert.ok(remote.detail.includes('(network)'))
  assert.ok(remote.detail.includes('auth=cookie'))
  assert.ok(remote.detail.includes('access-control=on'))
  assert.ok(remote.detail.includes('xhost=closed'))

  const open = await x11_bind_check({
    config: { listen: ['tcp'], listenHost: '100.64.0.1', authFile: auth },
    session: { noauth: false },
    xhost_open: true,
  })
  assert.equal(open.ok, false)
  assert.ok(open.detail.includes('access control'))

  const no_acl = await x11_bind_check({
    config: { listen: ['tcp'], listenHost: '100.64.0.1', authFile: auth, accessControl: false },
    session: { noauth: false },
  })
  assert.equal(no_acl.ok, false)

  const missing_auth = await x11_bind_check({
    config: { listen: ['tcp'], listenHost: '100.64.0.1', authFile: `${root}/absent` },
    session: { noauth: false },
  })
  assert.equal(missing_auth.ok, false)
  assert.ok(missing_auth.detail.includes('missing'))

  const wildcard = await x11_bind_check({
    config: { listen: ['tcp'], listenHost: '0.0.0.0', authFile: auth },
    session: { noauth: false },
  })
  assert.equal(wildcard.ok, true)
  assert.ok(wildcard.detail.includes('(wildcard)'))
  assert.ok(wildcard.detail.includes('0.0.0.0'))
  await cleanup()
})

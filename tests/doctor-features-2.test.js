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
await test('seat-config validates per-seat display/VT/card/input isolation', async () => {
  const root = await temp_root()
  const path = `${root}/seats.json`
  await writeFile(
    path,
    encoder.encode(JSON.stringify({
      seats: {
        seat0: { display: 1, vt: 1, cards: [{ path: '/dev/dri/card0' }], inputs: { paths: ['/dev/input/event0'] } },
        seat1: { display: 2, vt: 2, cards: [{ path: '/dev/dri/card1' }], inputs: { paths: ['/dev/input/event1'] } },
      },
    })),
  )
  const ok = await seat_config_check({ path })
  assert.equal(ok.name, 'seat-config')
  assert.equal(ok.ok, true)
  assert.ok(ok.detail.includes('2 seat(s)'))
  assert.ok(ok.detail.includes('per-seat auth dirs'))

  await writeFile(
    path,
    encoder.encode(JSON.stringify({
      seats: {
        seat0: { display: 1, vt: 1, cards: [{ path: '/dev/dri/card0' }] },
        seat1: { display: 1, vt: 1, cards: [{ path: '/dev/dri/card0' }] },
      },
    })),
  )
  const overlap = await seat_config_check({ path })
  assert.equal(overlap.ok, false)
  assert.ok(overlap.detail.includes('display 1'))
  assert.ok(overlap.detail.includes('vt 1'))

  const fallback = await seat_config_check({ path: `${root}/missing.json` })
  assert.equal(fallback.ok, true)
  assert.ok(fallback.detail.includes('default seat0'))
  await cleanup()
})
await test('seat-devices reports sysfs, udev ID_SEAT source, netlink and no libudev', async () => {
  const root = await temp_root()
  await mkdir(`${root}/input`)
  await mkdir(`${root}/drm`)
  await mkdir(`${root}/udev`)
  const row = await seat_devices_check({
    sysfs_input: `${root}/input`,
    sysfs_drm: `${root}/drm`,
    udev_dir: `${root}/udev`,
    udev_entries: [{ text: 'E:ID_SEAT=seat1\n' }, { text: 'E:ID_SEAT=seat2\n' }],
    netlink: true,
  })
  assert.equal(row.name, 'seat-devices')
  assert.equal(row.ok, true)
  assert.ok(row.detail.includes('sysfs:ok'))
  assert.ok(row.detail.includes('udev:ok'))
  assert.ok(row.detail.includes('no libudev'))
  assert.ok(row.detail.includes('id-seat:udev(2)'))
  assert.ok(row.detail.includes('netlink:ok'))

  const missing = await seat_devices_check({
    sysfs_input: `${root}/none`,
    sysfs_drm: `${root}/none`,
    udev_dir: `${root}/none`,
    netlink: false,
  })
  assert.equal(missing.ok, false)
  assert.ok(missing.detail.includes('sysfs:missing'))
  await cleanup()
})
await test('seat-leases, seat-logind and legacy-deps describe capability and isolation', async () => {
  const root = await temp_root()
  const card = `${root}/card0`
  await touch(card)
  const leases = await seat_leases_check({
    socket: `${root}/seatd.sock`,
    card,
    kernel: { text: '6.8.0', major: 6, minor: 8 },
  })
  assert.equal(leases.name, 'seat-leases')
  assert.equal(leases.ok, true)
  assert.ok(leases.detail.includes('seatd.sock:absent'))
  assert.ok(leases.detail.includes('drm-lease:kernel 6.8.0 ok'))

  const old_kernel = await seat_leases_check({
    socket: `${root}/seatd.sock`,
    card,
    kernel: { text: '4.14.0', major: 4, minor: 14 },
  })
  assert.equal(old_kernel.ok, false)
  assert.ok(old_kernel.detail.includes('lacks DRM leases'))

  const conflict = await seat_leases_check({
    socket: card,
    card,
    kernel: { text: '6.8.0', major: 6, minor: 8 },
  })
  assert.equal(conflict.ok, false)
  assert.ok(conflict.detail.includes('not a socket'))

  const seatsDir = `${root}/seats`
  await mkdir(seatsDir)
  const logind = await seat_logind_check({
    environment: { XDG_SESSION_ID: 'c2' },
    bus_present: true,
    seats_dir: seatsDir,
  })
  assert.equal(logind.name, 'seat-logind')
  assert.equal(logind.ok, true)
  assert.ok(logind.detail.includes('session=c2'))
  assert.ok(logind.detail.includes('device-fds:logind fd'))

  const disabled = await seat_logind_check({ environment: { DOMINUX_DISABLE_LOGIND: '1' } })
  assert.equal(disabled.ok, true)
  assert.ok(disabled.detail.includes('logind:disabled'))
  assert.ok(disabled.detail.includes('direct evdev'))

  const deps = await legacy_deps_check({ sys_libs: [] })
  assert.equal(deps.name, 'legacy-deps')
  assert.equal(deps.ok, true)
  assert.ok(deps.detail.includes('libudev:absent'))
  assert.ok(deps.detail.includes('no libudev/Avahi required'))
  const installed = await legacy_deps_check({ sys_libs: ['libudev.so.1', 'libavahi-client.so.3'] })
  assert.equal(installed.ok, true)
  assert.ok(installed.detail.includes('libudev:installed (unused)'))
  assert.ok(installed.detail.includes('avahi:installed (unused)'))
  await cleanup()
})
await test('seat-auth checks root/user cookie separation, modes and ownership', async () => {
  const tree = {
    '/run/dominux': ['xauthority-greeter-:1', 'seats'],
    '/run/dominux/seats': ['seat0'],
    '/run/dominux/seats/seat0/auth': ['root-a', 'user-a'],
  }
  const stats = {
    '/run/dominux': { mode: 0o40711, uid: 0 },
    '/run/dominux/xauthority-greeter-:1': { mode: 0o100600, uid: 0 },
    '/run/dominux/seats/seat0/auth/root-a': { mode: 0o100600, uid: 0 },
    '/run/dominux/seats/seat0/auth/user-a': { mode: 0o100600, uid: 1000 },
  }
  const stat = async (path) => stats[path] ?? new Error('ENOENT')
  const list = async (path) => tree[path] ?? new Error('ENOENT')
  const ok = await seat_auth_check({ stat, list })
  assert.equal(ok.name, 'seat-auth')
  assert.equal(ok.ok, true)
  assert.ok(ok.detail.includes('root:2 user:1'))
  assert.ok(ok.detail.includes('root/user separate'))

  const wrong_mode = await seat_auth_check({
    stat: async (path) => path.endsWith('user-a') ? { mode: 0o100644, uid: 1000 } : stats[path] ?? new Error('ENOENT'),
    list,
  })
  assert.equal(wrong_mode.ok, false)
  assert.ok(wrong_mode.detail.includes('!= 0600'))

  const root_owned_user = await seat_auth_check({
    stat: async (path) => path.endsWith('user-a') ? { mode: 0o100600, uid: 0 } : stats[path] ?? new Error('ENOENT'),
    list,
  })
  assert.equal(root_owned_user.ok, false)
  assert.ok(root_owned_user.detail.includes('user cookie owned by root'))

  const user_owned_root = await seat_auth_check({
    stat: async (path) => path.endsWith('root-a') ? { mode: 0o100600, uid: 1000 } : stats[path] ?? new Error('ENOENT'),
    list,
  })
  assert.equal(user_owned_root.ok, false)
  assert.ok(user_owned_root.detail.includes('root cookie not root-owned'))

  const none = await seat_auth_check({
    stat: async () => new Error('ENOENT'),
    list: async () => new Error('ENOENT'),
  })
  assert.equal(none.ok, true)
  assert.ok(none.detail.includes('no active DM cookies'))
})

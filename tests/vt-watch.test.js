// vt-watch — console-open fallback, the sysfs active-VT watcher and the
// release/return DRM-master transitions, plus VT gating of present/drain.

import { assert, test } from 'test:runner'
import { activated_console, create_control, IOCTL, open_tty } from '../src/backend/vt.js'
import { parse_active_vt, read_active_vt } from '../src/backend/console.js'
import { attach_vt, drain_display } from '../src/backend/display.js'

await test('EACCES on /dev/tty0 falls back to the controlling /dev/tty', async () => {
  const opened = await open_tty(['/dev/tty0', '/dev/tty', '/dev/console'], {
    open: async (path) => {
      if (path === '/dev/tty0') throw new Error('EACCES: /dev/tty0')
      if (path === '/dev/tty') return 7
      return -1
    },
    close: async () => null,
  }, async (shim, fd) => (fd === 7 ? 2 : 0))
  assert.deepEqual(opened, { fd: 7, path: '/dev/tty', active: 2 }, 'the controlling tty wins')
})

await test('a pty or ENOTTY console is rejected by the VT_GETSTATE probe', async () => {
  const closed = []
  const opened = await open_tty(['/dev/tty', '/dev/tty0'], {
    open: async (path) => (path === '/dev/tty' ? 4 : 5),
    close: async (fd) => {
      closed.push(fd)
      return null
    },
  }, async (shim, fd) => {
    if (fd === 4) return 0
    throw new Error('VT ioctl 0x5603: Inappropriate ioctl for device')
  })
  assert.equal(opened, null, 'neither fd names a real VT')
  assert.deepEqual(closed, [4, 5], 'both non-VT fds are closed')
})

await test('the active VT parses from sysfs as ttyN', async () => {
  assert.equal(parse_active_vt('tty2\n'), 2, 'tty2 is VT 2')
  assert.equal(parse_active_vt('not a vt'), null, 'no match is unknown')
  const vt = await read_active_vt({ read: async () => 'tty3' })
  assert.equal(vt, 3, 'the injected read returns the VT number')
})

const watch_harness = () => {
  const calls = []
  const events = []
  let current = 1
  const io = {
    kd_mode: async (mode) => calls.push(['kd', mode]),
    release_vt: async (value) => calls.push(['reldisp', value]),
    restore_mode: async () => calls.push(['restore']),
    set_master: async () => calls.push(['set_master']),
    drop_master: async () => calls.push(['drop_master']),
    close: async () => calls.push(['close']),
  }
  const control = create_control({
    io,
    release_signal: null,
    acquire_signal: null,
    vt: 1,
    retry_ms: 0,
    watch_ms: 0,
    active_vt: async () => current,
    log: (message) => events.push(`log:${message}`),
    on_acquired: () => events.push('acquired'),
    on_released: () => events.push('released'),
  })
  return { calls, events, control, set_current: (value) => (current = value) }
}

await test('the active-VT watcher releases and reacquires DRM master across a switch', async () => {
  const { calls, events, control, set_current } = watch_harness()
  assert.equal(await control.tick(), true, 'our VT is active')
  assert.deepEqual(calls, [], 'no ioctl while we own the VT')
  set_current(2)
  assert.equal(await control.tick(), false, 'the switch away pauses presentation')
  assert.deepEqual(calls, [['drop_master']], 'DRM master is dropped and no handshake is sent')
  assert.equal(control.active(), false, 'the VT is no longer ours')
  assert.deepEqual(events, ['log:dominux: VT left; presentation paused', 'released'], 'the display is told to stop')
  assert.equal(await control.tick(), false, 'still away')
  assert.equal(calls.length, 1, 'no repeated drop while away')
  set_current(1)
  assert.equal(await control.tick(), true, 'returning reacquires master and presents')
  assert.deepEqual(calls, [['drop_master'], ['set_master']], 'master comes back once')
  assert.equal(control.active(), true, 'the VT is ours again')
  assert.deepEqual(events.slice(2), ['log:dominux: VT acquired', 'acquired'], 'the reacquire flow runs')
})

await test('a released VT gates present, drain and scanout hooks', async () => {
  const calls = []
  let active = false
  let tick = false
  const display = {
    present: async () => calls.push('present'),
    drain: async () => calls.push('drain'),
    close: async () => calls.push('close'),
    poll_timeout: () => 5000,
  }
  const vt = {
    active: () => active,
    tick: async () => tick,
    stop: async () => calls.push('stop'),
    wait_ms: () => 250,
  }
  const backend = {
    presentScanout: async () => calls.push('scanout'),
    presentDirect: async () => calls.push('direct'),
  }
  attach_vt(display, vt, backend)
  assert.equal(await display.present({}), null, 'present is skipped')
  assert.equal(await display.drain({}), null, 'drain is skipped')
  assert.equal(await backend.presentScanout(), null, 'kms scanout is skipped')
  assert.equal(await backend.presentDirect(), false, 'direct scanout is skipped')
  assert.deepEqual(calls, [], 'no KMS write while the VT is away')
  assert.equal(display.poll_timeout({}, 0), 250, 'the poll loop wakes for the watcher')
  active = true
  tick = true
  await display.present({})
  await display.drain({})
  await backend.presentScanout()
  await backend.presentDirect()
  assert.deepEqual(calls, ['present', 'drain', 'scanout', 'direct'], 'the hooks resume on return')
  calls.length = 0
  await display.close()
  assert.deepEqual(calls, ['stop', 'close'], 'stop drops master before close')
})

await test('drain_display returns early without KMS work when the VT is released', async () => {
  const calls = []
  const state = {
    backend: {
      vt: { active: () => false },
      drms: new Map([[0, { index: 0, drm: { fd: 5 } }]]),
      readDrmEvents: async () => {
        calls.push('drm')
        return []
      },
    },
    hooks: {},
  }
  const input = { drain: async () => calls.push('input') }
  assert.equal(await drain_display(state, input), null)
  assert.deepEqual(calls, [], 'no DRM drain, flush or input work while the VT is away')
})

await test('a failed reopen after VT_ACTIVATE restores the original VT', async () => {
  const calls = []
  const shim = {
    close: async (fd) => calls.push(['close', fd]),
    errno: async () => 22,
    strerror: async () => 'Invalid argument',
  }
  const ioctl = async (fd, request, value) => {
    calls.push(['ioctl', request, value])
    return 0
  }
  const result = await activated_console(
    shim,
    ioctl,
    { fd: 5 },
    9,
    ['/dev/tty0'],
    async () => new Error('EACCES: /dev/tty0'),
    1,
  )
  assert.ok(result instanceof Error, 'the failure is an error value')
  assert.deepEqual(calls, [
    ['ioctl', IOCTL.VT_ACTIVATE, 9],
    ['ioctl', IOCTL.VT_WAITACTIVE, 9],
    ['ioctl', IOCTL.VT_ACTIVATE, 1],
    ['ioctl', IOCTL.VT_WAITACTIVE, 1],
    ['close', 5],
  ], 'the original VT is restored before the old fd is closed')
})

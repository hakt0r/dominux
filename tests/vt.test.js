// vt — pure VT ownership: ioctl numbers, the vt_mode wire layout, the
// release/acquire state machine and the no-console degradation.

import { assert, test } from 'test:runner'
import {
  create_control,
  decode_vt_mode,
  decode_vt_stat,
  encode_vt_mode,
  IOCTL,
  KD,
  NATIVE_LITTLE_ENDIAN,
  ACQUIRE_SIGNAL,
  open_vt,
  RELEASE_SIGNAL,
  RELEASE_SWITCH,
  VT,
  VT_MODE_SIZE,
  VT_STAT_SIZE,
} from '../src/backend/vt.js'
import { drm_io, DRM_IOCTL_DROP_MASTER, DRM_IOCTL_SET_MASTER } from '../src/backend/drm.js'

const harness = (overrides = {}, options = {}) => {
  const calls = []
  const events = []
  const io = {
    kd_mode: async (mode) => calls.push(['kd', mode]),
    release_vt: async (value) => calls.push(['reldisp', value]),
    restore_mode: async () => calls.push(['restore']),
    current_vt: async () => options.current_vt ?? 0,
    set_master: async () => calls.push(['set_master']),
    drop_master: async () => calls.push(['drop_master']),
    close: async () => calls.push(['close']),
    ...overrides,
  }
  const signal = { release: { value: 0 }, acquire: { value: 0 } }
  const control = create_control({
    io,
    release_signal: signal.release,
    acquire_signal: signal.acquire,
    vt: options.vt ?? 0,
    retry_ms: 0,
    log: (message) => events.push(`log:${message}`),
    on_acquired: () => events.push('acquired'),
    on_released: () => events.push('released'),
  })
  return { calls, events, signal, control }
}

await test('the DRM master ioctls are the kernel _IO numbers', () => {
  assert.equal(drm_io(0x1e), 0x641e, 'SET_MASTER is _IO(0x64, 0x1e)')
  assert.equal(drm_io(0x1f), 0x641f, 'DROP_MASTER is _IO(0x64, 0x1f)')
  assert.equal(DRM_IOCTL_SET_MASTER, 0x641e, 'the exported SET_MASTER number')
  assert.equal(DRM_IOCTL_DROP_MASTER, 0x641f, 'the exported DROP_MASTER number')
})

await test('the VT ioctl numbers match linux/vt.h and linux/kd.h', () => {
  assert.equal(IOCTL.VT_OPENQRY, 0x5600, 'VT_OPENQRY')
  assert.equal(IOCTL.VT_GETMODE, 0x5601, 'VT_GETMODE')
  assert.equal(IOCTL.VT_SETMODE, 0x5602, 'VT_SETMODE')
  assert.equal(IOCTL.VT_GETSTATE, 0x5603, 'VT_GETSTATE')
  assert.equal(IOCTL.VT_RELDISP, 0x5605, 'VT_RELDISP')
  assert.equal(IOCTL.VT_ACTIVATE, 0x5606, 'VT_ACTIVATE')
  assert.equal(IOCTL.VT_WAITACTIVE, 0x5607, 'VT_WAITACTIVE')
  assert.equal(IOCTL.KDSETMODE, 0x4b3a, 'KDSETMODE')
  assert.equal(KD.TEXT, 0, 'KD_TEXT')
  assert.equal(KD.GRAPHICS, 1, 'KD_GRAPHICS')
  assert.equal(VT.AUTO, 0, 'VT_AUTO')
  assert.equal(VT.PROCESS, 1, 'VT_PROCESS, not VT_AUTO')
  assert.equal(VT.ACKACQ, 2, 'VT_ACKACQ')
  assert.equal(RELEASE_SWITCH, 1, 'VT_RELDISP 1 completes a switch away')
  assert.equal(RELEASE_SIGNAL, 34, 'SIGRTMIN is the release signal')
  assert.equal(ACQUIRE_SIGNAL, 35, 'SIGRTMIN+1 is the acquire signal')
})

await test('vt_mode is 8 bytes: two chars then three native shorts', () => {
  const bytes = encode_vt_mode({ mode: VT.PROCESS, relsig: RELEASE_SIGNAL, acqsig: 10, frsig: 0 })
  assert.equal(VT_MODE_SIZE, 8, 'sizeof(struct vt_mode)')
  assert.equal(bytes.length, VT_MODE_SIZE, 'the encoder writes the kernel size')
  assert.equal(bytes[0], VT.PROCESS, 'mode is the first byte')
  assert.equal(bytes[1], 0, 'waitv is the second byte')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  assert.equal(view.getInt16(2, NATIVE_LITTLE_ENDIAN), RELEASE_SIGNAL, 'relsig at offset 2')
  assert.equal(view.getInt16(4, NATIVE_LITTLE_ENDIAN), 10, 'acqsig at offset 4')
  assert.equal(view.getInt16(6, NATIVE_LITTLE_ENDIAN), 0, 'frsig at offset 6')
})

await test('vt_mode round-trips so the previous mode can be restored', () => {
  const mode = { mode: VT.AUTO, waitv: 1, relsig: 12, acqsig: 10, frsig: 0 }
  assert.deepEqual(decode_vt_mode(encode_vt_mode(mode)), mode, 'every field survives')
  assert.deepEqual(decode_vt_mode(encode_vt_mode({})), {
    mode: VT.AUTO,
    waitv: 0,
    relsig: 0,
    acqsig: 0,
    frsig: 0,
  }, 'the default is VT_AUTO with no signals')
})

await test('vt_stat is three native u16 fields', () => {
  const bytes = new Uint8Array(VT_STAT_SIZE)
  const view = new DataView(bytes.buffer)
  view.setUint16(0, 7, NATIVE_LITTLE_ENDIAN)
  view.setUint16(2, 0, NATIVE_LITTLE_ENDIAN)
  view.setUint16(4, 0x0042, NATIVE_LITTLE_ENDIAN)
  assert.deepEqual(decode_vt_stat(bytes), { v_active: 7, v_signal: 0, v_state: 0x0042 }, 'the kernel layout')
  assert.equal(VT_STAT_SIZE, 6, 'sizeof(struct vt_stat)')
})

await test('a startup acquire signal acknowledges the VT without releasing it', async () => {
  const { calls, events, signal, control } = harness()
  signal.acquire.value = 1
  assert.equal(await control.tick(), true, 'the VT stays active')
  assert.deepEqual(calls, [['reldisp', VT.ACKACQ]], 'only the acquisition is acknowledged')
  assert.deepEqual(events, [], 'no release or acquire transition is reported')
})

await test('an idle display presents and issues no ioctl', async () => {
  const { calls, control } = harness()
  assert.equal(await control.tick(), true, 'active and master')
  assert.deepEqual(calls, [], 'nothing to do on a quiet tick')
  assert.equal(control.release_requested(), false, 'no release pending')
  assert.equal(control.acquire_requested(), false, 'no acquire pending')
})

await test('a release request drops master, returns to text and skips the frame', async () => {
  const { calls, events, signal, control } = harness()
  await control.tick()
  signal.release.value = 1
  assert.equal(control.release_requested(), true, 'the delivered signal is a release request')
  assert.equal(control.acquire_requested(), false, 'a release is not an acquire')
  assert.equal(await control.tick(), false, 'the released frame is skipped')
  assert.deepEqual(calls, [['drop_master'], ['kd', KD.TEXT], ['reldisp', RELEASE_SWITCH]], 'the handshake order')
  assert.deepEqual(events, ['log:dominux: VT released', 'released'], 'the display is told to stop presenting')
  assert.equal(control.active(), false, 'the VT is no longer ours')
  assert.equal(control.release_requested(), false, 'the request is consumed')
  assert.equal(await control.tick(), false, 'a released display stays quiet')
  assert.equal(calls.length, 3, 'no ioctl on subsequent released ticks')
})

await test('an acquire request takes master, returns to graphics and presents', async () => {
  const { calls, events, signal, control } = harness()
  signal.release.value = 1
  await control.tick()
  calls.length = 0
  events.length = 0
  signal.acquire.value = 1
  assert.equal(control.acquire_requested(), true, 'the delivered signal is an acquire request')
  assert.equal(control.release_requested(), false, 'an acquire is not a release')
  assert.equal(await control.tick(), true, 'the acquired frame is presented')
  assert.deepEqual(calls, [['set_master'], ['kd', KD.GRAPHICS], ['reldisp', VT.ACKACQ]], 'the handshake order')
  assert.deepEqual(
    events,
    ['log:dominux: VT acquired', 'acquired'],
    'the display is told to re-set the CRTC and redraw',
  )
  assert.equal(control.active(), true, 'the VT is ours again')
})

await test('a switch away that overtook the acquire stops presenting on the next tick', async () => {
  let current = 7
  const { calls, signal, control } = harness({ current_vt: async () => current }, { vt: 7 })
  assert.equal(await control.tick(), true, 'the first tick confirms the console is on our VT')
  signal.release.value = 1
  await control.tick()
  signal.acquire.value = 1
  assert.equal(await control.tick(), true, 'a separate acquire signal returns to presentation')
  calls.length = 0
  current = 3
  assert.equal(await control.tick(), false, 'VT_GETSTATE shows another VT, so the frame is skipped')
  assert.deepEqual(calls, [['drop_master'], ['kd', KD.TEXT]], 'master and graphics are given back once')
  assert.equal(control.active(), false, 'the control is released again')
  assert.equal(await control.tick(), false, 'and stays quiet until a real acquire arrives')
})

await test('a refused SET_MASTER skips the frame, logs once and retries', async () => {
  let busy = 1
  const calls = []
  const logs = []
  const io = {
    kd_mode: async (mode) => calls.push(['kd', mode]),
    release_vt: async (value) => calls.push(['reldisp', value]),
    restore_mode: async () => null,
    set_master: async () => {
      if (busy === 1) {
        busy = 0
        throw new Error('dominux: DRM SET_MASTER: Device or resource busy')
      }
      calls.push(['set_master'])
    },
    drop_master: async () => calls.push(['drop_master']),
    close: async () => null,
  }
  const signal = { release: { value: 0 }, acquire: { value: 0 } }
  const control = create_control({
    io,
    release_signal: signal.release,
    acquire_signal: signal.acquire,
    retry_ms: 0,
    log: (message) => logs.push(message),
  })
  signal.release.value = 1
  await control.tick()
  calls.length = 0
  signal.acquire.value = 1
  assert.equal(await control.tick(), false, 'without master there is no frame')
  assert.deepEqual(logs, [
    'dominux: VT released',
    'dominux: DRM SET_MASTER: Device or resource busy',
    'dominux: VT acquire: DRM master refused',
  ], 'one line per event, not one per tick')
  assert.equal(await control.tick(), true, 'the retry takes master and presents')
  assert.deepEqual(calls, [['reldisp', VT.ACKACQ], ['set_master'], ['kd', KD.GRAPHICS], ['reldisp', VT.ACKACQ]])
})

await test('a failing ioctl during a release is a value, not a crash', async () => {
  let failing = true
  const { calls, events, signal, control } = harness({
    drop_master: async () => {
      if (failing) throw new Error('dominux: DRM DROP_MASTER: Invalid argument')
      calls.push(['drop_master'])
    },
  })
  signal.release.value = 1
  assert.equal(await control.tick(), false, 'the frame is still skipped')
  assert.deepEqual(events, [
    'log:dominux: DRM DROP_MASTER: Invalid argument',
    'log:dominux: VT released',
    'released',
  ], 'the failure is logged')
  failing = false
  signal.acquire.value = 1
  await control.tick()
  signal.release.value = 2
  assert.equal(await control.tick(), false, 'the next release still runs')
  assert.ok(calls.some(([name]) => name === 'drop_master'), 'and reaches the ioctl once it works')
})

await test('stop drops DRM master before text mode, restore and close', async () => {
  const { calls, control } = harness()
  assert.equal(await control.tick(), true, 'owns the VT and DRM master')
  calls.length = 0
  await control.stop()
  assert.deepEqual(
    calls,
    [['drop_master'], ['kd', KD.TEXT], ['reldisp', VT.ACKACQ], ['restore'], ['close']],
    'drop_master comes first so SIGTERM hands the console back at once',
  )
})

await test('stop restores the console even after a release', async () => {
  const { calls, signal, control } = harness()
  signal.release.value = 1
  await control.tick()
  calls.length = 0
  await control.stop()
  assert.deepEqual(
    calls,
    [['kd', KD.TEXT], ['reldisp', VT.ACKACQ], ['restore'], ['close']],
    'text, ack, restore, close',
  )
  assert.equal(await control.tick(), false, 'a stopped control never presents')
  signal.acquire.value = 1
  assert.equal(control.acquire_requested(), false, 'a stopped control ignores signals')
  assert.equal(await control.tick(), false, 'and issues no ioctl')
  await control.stop()
  assert.equal(calls.length, 4, 'stop is idempotent')
})

await test('no console still watches the active VT and drops DRM master', async () => {
  const logs = []
  const control = await open_vt({
    drm_fd: 0,
    open_console: async () => null,
    read_active_vt: async () => 3,
    log: (message) => logs.push(message),
  })
  assert.ok(control !== null, 'a watcher control keeps the display gated')
  assert.equal(control.active(), true, 'starts holding the console and DRM master')
  assert.equal(control.wait_ms(), 250, 'the poll loop wakes for the active-VT check')
  assert.equal(logs.length, 1, 'one line, not a traceback')
  assert.match(logs[0], /without VT control/, 'the line says what was skipped')
  assert.match(logs[0], /VT_PROCESS not set/, 'and that VT_PROCESS was not set')
})

await test('a failing console open degrades to the active-VT watcher', async () => {
  const logs = []
  const control = await open_vt({
    drm_fd: 7,
    open_console: async () => {
      throw new Error('ENOENT: /dev/tty0')
    },
    read_active_vt: async () => 3,
    log: (message) => logs.push(message),
  })
  assert.ok(control !== null, 'the server keeps watching the active VT')
  assert.equal(control.active(), true, 'the DRM master is still owned initially')
  assert.equal(logs.length, 1, 'one line')
})

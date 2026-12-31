// evdev-grab — EVIOCGRAB through the shim scalar ioctl, pause/resume with
// stale queue discard and resync-on-resume, and the logind device adapter.

import { assert, test } from 'test:runner'
import { open_input } from '../src/backend/evdev.js'
import { EVIOCGRAB } from '../src/backend/evdev_probe.js'
import { EV_KEY, EV_REL, EV_SYN, REL_X, SYN_REPORT } from '../src/backend/evdev_events.js'
import { open_client } from './wire.js'
import { make_node, make_shim } from './fixtures/evdev-shim.js'

const BTN_LEFT = 0x110
const REL_Y = 1

const frame = (node, events) => node.push(...events, { type: EV_SYN, code: SYN_REPORT, value: 0 })

const with_grab = () => {
  const shim = make_shim()
  const grabs = []
  shim.ioctl_val = async (fd, request, value) => {
    grabs.push([fd, request, value])
    return 0
  }
  return { shim, grabs }
}

await test('EVIOCGRAB is the scalar _IOW number and grabbing is balanced', () => {
  assert.equal(EVIOCGRAB, 0x40044590)
})

await test('opened input devices are grabbed, ungrab on pause and regrab on resume', async () => {
  const { shim, grabs } = with_grab()
  const path = '/dev/input/event9'
  const node = make_node({ name: 'USB Mouse', key_cap: [BTN_LEFT], rel_cap: [REL_X, REL_Y] })
  shim.add_node(path, node)
  const input = await open_input({ shim, list_paths: () => [path], rescan_ms: 10000, grab: true })
  const { state } = open_client()
  state.resources.get(state.screen.root).mapped = true
  await input.drain(state)
  assert.equal(grabs.length, 1)
  assert.deepEqual(grabs[0], [node.fd, EVIOCGRAB, 1], 'the device is grabbed with value 1')

  frame(node, [{ type: EV_KEY, code: BTN_LEFT, value: 1 }])
  await input.drain(state)
  assert.equal(state.input.pointer.buttons & 2, 2, 'the button is held before the pause')

  await input.pause(state)
  assert.equal(input.paused, true)
  assert.equal(state.input.pointer.buttons & 2, 0, 'pausing releases held input to clients')
  assert.deepEqual(grabs.at(-1), [node.fd, EVIOCGRAB, 0], 'pause ungrabs the device')
  assert.deepEqual(input.fds, [], 'a paused input exposes no poll fds')

  const x = state.input.pointer.x
  frame(node, [
    { type: EV_KEY, code: BTN_LEFT, value: 1 },
    { type: EV_REL, code: REL_X, value: 80 },
  ])
  node.set_key_state([])
  assert.equal(await input.drain(state), null, 'paused drains read nothing')
  assert.ok(node.events.length > 0, 'stale events stay queued in the kernel while paused')

  await input.resume(state)
  assert.equal(input.paused, false)
  assert.deepEqual(grabs.at(-1), [node.fd, EVIOCGRAB, 1], 'resume grabs the device again')
  assert.equal(state.input.pointer.x, x, 'the stale queued motion was discarded')
  assert.equal(state.input.pointer.buttons & 2, 0, 'the stale queued press was discarded')
  assert.equal(input.fds.length, 1)

  await input.pause(state)
  node.set_key_state([BTN_LEFT])
  await input.resume(state)
  assert.equal(state.input.pointer.buttons & 2, 2, 'resync re-presses a physically held button')
  await input.close()
  assert.equal(grabs.at(-1)[2], 0, 'close releases the grab')
})

await test('logind TakeDevice fds drive the device and Pause/Resume signals swap it', async () => {
  const shim = make_shim()
  const path = '/dev/input/event4'
  const node = make_node({ name: 'Seat Keyboard', key_cap: [BTN_LEFT], rel_cap: [REL_X, REL_Y] })
  shim.add_node(path, node)
  const taken = []
  const released = []
  const closed = { watch: false, adapter: false }
  let handlers = null
  const devnum = { major: 13, minor: 68 }
  const logind = {
    take_device: async ({ devnum: asked }) => {
      taken.push(asked)
      const fd = await shim.open(path, 0, 0)
      return { ok: true, fd, paused: false }
    },
    release_device: async ({ devnum: asked }) => {
      released.push(asked)
      return { ok: true }
    },
    watch: (next) => {
      handlers = next
      return {
        ok: true,
        close: () => {
          closed.watch = true
        },
      }
    },
    tick: async () => null,
    close: async () => {
      closed.adapter = true
    },
  }
  const input = await open_input({
    shim,
    list_paths: () => [path],
    rescan_ms: 10000,
    logind,
    devnum_of: async () => devnum,
  })
  const { state } = open_client()
  state.resources.get(state.screen.root).mapped = true
  await input.drain(state)
  assert.deepEqual(taken, [devnum], 'TakeDevice is asked for the node devnum')
  const device = state.input.evdev[0]
  assert.equal(device.fromLogind, true)
  assert.deepEqual(device.devnum, devnum)
  assert.ok(handlers !== null, 'Pause/ResumeDevice watched')

  await handlers.on_pause({ ...devnum, type: 'pause' }, {
    ok: true,
    action: 'release',
    release: true,
    close: false,
    wait: true,
  })
  assert.equal(input.paused, true)
  const oldFd = device.fd
  const newFd = await shim.open(path, 0, 0)
  await handlers.on_resume(
    { ...devnum, fd: newFd },
    { ok: true, action: 'resume', fd: newFd, resumed: true },
  )
  assert.equal(input.paused, false)
  assert.equal(device.fd, newFd, 'ResumeDevice supplies the replacement fd')
  assert.ok(shim.closed.includes(oldFd), 'the revoked fd is closed')
  await input.close()
  assert.equal(closed.watch, true)
  assert.equal(closed.adapter, true)
  assert.ok(released.length >= 1, 'closing releases the logind device')
})

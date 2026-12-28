// evdev-resync — SYN_DROPPED re-reads key state and releases lost pointer
// buttons and touch contacts instead of leaving stuck bits.

import { assert, test } from 'test:runner'
import { CORE } from 'rt:x11/server/protocol/opcodes.js'
import { XINPUT, XINPUT_EVENT } from 'rt:x11/server/protocol/xinput.js'
import { open_input } from '../src/backend/evdev.js'
import { open_client, request, send, u16, u32 } from './wire.js'
import { make_node, make_shim } from './fixtures/evdev-shim.js'

const ALL_DEVICES = 0
const EV_KEY = 1
const EV_SYN = 0
const SYN_DROPPED = 3
const SYN_REPORT = 0
const BTN_LEFT = 0x110
const BTN_TOUCH = 0x14a
const ABS_X = 0
const ABS_Y = 1
const REL_X = 0
const REL_Y = 1
const BUTTON_RELEASE = 1 << 5

const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const named_body = (name) => {
  const bytes = [...new TextEncoder().encode(name)]
  return [...u16(bytes.length), ...u16(0), ...bytes]
}
const major_of = (state, client) =>
  send(state, client, request(CORE.QueryExtension, 0, named_body('XInputExtension'))).bytes[9]

const select_release = (state, client, major) =>
  send(
    state,
    client,
    request(major, XINPUT.XISelectEvents, [
      ...u32(state.screen.root),
      ...u16(1),
      ...u16(0),
      ...u16(ALL_DEVICES),
      ...u16(1),
      ...u32(BUTTON_RELEASE),
    ]),
  )

const setup = async (node) => {
  const shim = make_shim()
  const paths = ['/dev/input/event9']
  shim.add_node(paths[0], node)
  const input = await open_input({ shim, list_paths: () => paths, rescan_ms: 10000 })
  const { state, client } = open_client()
  const major = major_of(state, client)
  await input.drain(state)
  select_release(state, client, major)
  client.out.length = 0
  return { shim, node, input, state, client }
}

const drop = (node) => {
  node.push(
    { type: EV_SYN, code: SYN_DROPPED, value: 0 },
    { type: EV_SYN, code: SYN_REPORT, value: 0 },
  )
}

const releases = (client) =>
  client.out.filter((bytes) =>
    bytes[0] === 35 &&
    view(bytes).getUint16(8, true) === XINPUT_EVENT.ButtonRelease
  )

await test('SYN_DROPPED releases a held pointer button and clears the device key set', async () => {
  const node = make_node({ name: 'Mouse', key_cap: [BTN_LEFT], rel_cap: [REL_X, REL_Y] })
  const { node: mouse, input, state, client } = await setup(node)
  const device = input.devices[0]
  mouse.push({ type: EV_KEY, code: BTN_LEFT, value: 1 }, { type: EV_SYN, code: SYN_REPORT, value: 0 })
  await input.drain(state)
  assert.equal(state.input.pointer.buttons & 1, 1, 'the button is held before the drop')
  client.out.length = 0

  mouse.set_key_state([])
  drop(mouse)
  await input.drain(state)

  assert.equal(state.input.pointer.buttons, 0, 'the lost button was released')
  assert.equal(device.keys.size, 0, 'no held key bits remain after resync')
  const events = releases(client)
  assert.equal(events.length, 1, 'an XI2 ButtonRelease was delivered')
  assert.equal(view(events[0]).getUint32(16, true), 1, 'button 1')
  assert.equal(view(events[0]).getUint16(52, true), device.xiId, 'sourceid is the physical slave')
})

await test('SYN_DROPPED releases a held touch contact on a direct touchscreen', async () => {
  const node = make_node({
    name: 'Touchscreen',
    key_cap: [BTN_TOUCH],
    abs_cap: [ABS_X, ABS_Y],
    props: [1],
    abs_ranges: {
      [ABS_X]: { minimum: 0, maximum: 4095, value: 2048 },
      [ABS_Y]: { minimum: 0, maximum: 4095, value: 2048 },
    },
  })
  const { node: screen, input, state, client } = await setup(node)
  const device = input.devices[0]
  screen.push({ type: EV_KEY, code: BTN_TOUCH, value: 1 }, { type: EV_SYN, code: SYN_REPORT, value: 0 })
  await input.drain(state)
  assert.equal(state.input.pointer.buttons & 1, 1, 'the touch pressed button 1')
  client.out.length = 0

  screen.set_key_state([])
  drop(screen)
  await input.drain(state)

  assert.equal(state.input.pointer.buttons, 0, 'the touch release cleared the button')
  assert.equal(device.touching, false, 'no touch is left active')
  const events = releases(client)
  assert.equal(events.length, 1, 'the lost touch produced a release')
  assert.equal(view(events[0]).getUint32(16, true), 1, 'button 1 release')
  assert.equal(view(events[0]).getUint16(52, true), device.xiId)
})

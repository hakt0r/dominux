// input-wheel — raw evdev wheel events through the real decoder, device layer
// and server input into core X button 4/5/6/7 and XI2 scroll valuators.

import { assert, test } from 'test:runner'
import { CORE, EVENT_MASK, FOCUS } from 'rt:x11/server/protocol/opcodes.js'
import { XINPUT, XINPUT_EVENT } from 'rt:x11/server/protocol/xinput.js'
import { create_window, set_event_mask } from 'rt:x11/server/windows.js'
import { open_input } from '../src/backend/evdev.js'
import {
  EV_REL,
  EV_SYN,
  REL_HWHEEL,
  REL_HWHEEL_HI_RES,
  REL_WHEEL,
  REL_WHEEL_HI_RES,
  REL_X,
  REL_Y,
} from '../src/backend/evdev_events.js'
import { open_client, request, send, u16, u32 } from './wire.js'
import { make_node, make_shim } from './fixtures/evdev-shim.js'

const BTN_LEFT = 0x110
const BTN_RIGHT = 0x111
const BTN_MIDDLE = 0x112
const SYN_REPORT = 0
const BUTTON_MASK = EVENT_MASK.ButtonPress | EVENT_MASK.ButtonRelease
const BUTTON4_MASK = 1 << (8 + 3)
const ALL_MASTER = 1

const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const fp3232 = (v, offset) => v.getInt32(offset, true) + (v.getUint32(offset + 4, true) >>> 0) / 0x100000000
const named_body = (name) => {
  const bytes = [...new TextEncoder().encode(name)]
  return [...u16(bytes.length), ...u16(0), ...bytes]
}

const razer_caps = [REL_X, REL_Y, REL_WHEEL, REL_WHEEL_HI_RES]

const setup = async (rel_cap = razer_caps) => {
  const shim = make_shim()
  const path = '/dev/input/event4'
  const node = make_node({
    name: 'Razer Razer DeathAdder V2',
    key_cap: [BTN_LEFT, BTN_RIGHT, BTN_MIDDLE],
    rel_cap,
  })
  shim.add_node(path, node)
  const input = await open_input({ shim, list_paths: () => [path], rescan_ms: 10000 })
  const { state, client } = open_client()
  const window = create_window(state, client, state.resources.get(state.screen.root), client.base | 0x200, {
    x: 100,
    y: 100,
    width: 400,
    height: 300,
    borderWidth: 0,
    depth: 24,
    windowClass: 1,
    visual: state.screen.rootVisual,
    attributes: {},
  })
  window.mapped = true
  set_event_mask(window, client, BUTTON_MASK)
  state.input.pointer.x = 150
  state.input.pointer.y = 180
  state.input.keyboard.focus = FOCUS.PointerRoot
  await input.drain(state)
  client.out.length = 0
  return { shim, node, input, state, client, window }
}

const frame = (node, events) => {
  node.push(...events, { type: EV_SYN, code: SYN_REPORT, value: 0 })
}

const rel = (code, value) => ({ type: EV_REL, code, value })

const core_buttons = (client) =>
  client.out
    .filter((bytes) => bytes[0] === 4 || bytes[0] === 5)
    .map((bytes) => ({
      type: bytes[0],
      button: bytes[1],
      state: view(bytes).getUint16(28, true),
      rootX: view(bytes).getInt16(20, true),
      rootY: view(bytes).getInt16(22, true),
      eventX: view(bytes).getInt16(24, true),
      eventY: view(bytes).getInt16(26, true),
    }))

const xi_events = (client, evtype) =>
  client.out
    .filter((bytes) => bytes[0] === 35 && view(bytes).getUint16(8, true) === evtype)

const xi_motion = (client) => xi_events(client, XINPUT_EVENT.Motion).at(-1)

const valuator_values = (bytes) => {
  const v = view(bytes)
  const values = new Map()
  let at = 84 + Math.max(1, v.getUint16(50, true)) * 4
  for (let axis = 0; axis < v.getUint16(50, true) * 32; axis++) {
    if (v.getUint32(84 + Math.floor(axis / 32) * 4, true) & (1 << (axis & 31))) {
      values.set(axis, fp3232(v, at))
      at += 8
    }
  }
  return values
}

await test('raw REL_WHEEL_HI_RES 120 yields a core button 4 press and release with clean state', async () => {
  const { node, input, state, client } = await setup()
  frame(node, [rel(REL_WHEEL_HI_RES, 120)])
  await input.drain(state)
  assert.deepEqual(core_buttons(client), [
    { type: 4, button: 4, state: 0, rootX: 150, rootY: 180, eventX: 50, eventY: 80 },
    { type: 5, button: 4, state: BUTTON4_MASK, rootX: 150, rootY: 180, eventX: 50, eventY: 80 },
  ], 'press carries the pre-press state and release carries Button4Mask at the pointer position')
  assert.equal(state.input.pointer.buttons, 0, 'no stuck wheel button')
})

await test('kernel legacy REL_WHEEL alongside REL_WHEEL_HI_RES does not double the detent', async () => {
  const { node, input, state, client } = await setup()
  frame(node, [rel(REL_WHEEL, 1), rel(REL_WHEEL_HI_RES, 120)])
  await input.drain(state)
  assert.equal(core_buttons(client).filter((event) => event.type === 4).length, 1, 'one press in the frame')
  assert.equal(state.input.pointer.buttons, 0, 'the release left nothing held')
})

await test('raw REL_WHEEL_HI_RES 40 x3 accumulates one detent and keeps the remainder', async () => {
  const { node, input, state, client } = await setup()
  for (let notch = 0; notch < 2; notch++) {
    frame(node, [rel(REL_WHEEL_HI_RES, 40)])
    await input.drain(state)
    assert.equal(core_buttons(client).length, 0, 'fractional units stay silent')
    client.out.length = 0
  }
  frame(node, [rel(REL_WHEEL_HI_RES, 40)])
  await input.drain(state)
  assert.deepEqual(core_buttons(client).map((event) => event.type), [4, 5], '120 units emit one detent')
})

await test('a hi-res-only kernel mouse maps negative vertical motion to button 5', async () => {
  const { node, input, state, client } = await setup([REL_X, REL_Y, REL_WHEEL_HI_RES])
  frame(node, [rel(REL_WHEEL_HI_RES, -120)])
  await input.drain(state)
  assert.deepEqual(core_buttons(client).map((event) => [event.type, event.button]), [[4, 5], [5, 5]])
  assert.equal(state.input.pointer.buttons, 0)
})

await test('raw legacy REL_WHEEL and horizontal REL_HWHEEL map to buttons 4/5 and 6/7', async () => {
  const { node, input, state, client } = await setup([REL_X, REL_Y, REL_WHEEL, REL_HWHEEL])
  const cases = [
    [REL_WHEEL, 1, 4],
    [REL_WHEEL, -1, 5],
    [REL_HWHEEL, 1, 7],
    [REL_HWHEEL, -1, 6],
  ]
  for (const [code, value, button] of cases) {
    frame(node, [rel(code, value)])
    await input.drain(state)
    assert.deepEqual(
      core_buttons(client).map((event) => [event.type, event.button]),
      [[4, button], [5, button]],
      `code ${code} value ${value} is button ${button}`,
    )
    assert.equal(state.input.pointer.buttons, 0, 'no stuck wheel button')
    client.out.length = 0
  }
})

await test('raw wheel reaches the window under the pointer with the pointer position', async () => {
  const { node, input, state, client } = await setup()
  frame(node, [rel(REL_WHEEL_HI_RES, 120)])
  await input.drain(state)
  const press = core_buttons(client).find((event) => event.type === 4)
  assert.ok(press !== undefined, 'the focused client sees the press')
  assert.deepEqual(
    [press.rootX, press.rootY, press.eventX, press.eventY],
    [150, 180, 50, 80],
    'root and window-relative coordinates name the pointer',
  )
})

await test('wheel events reach a client selecting only core button masks under PointerRoot focus', async () => {
  const { node, input, state, client } = await setup()
  state.input.keyboard.focus = FOCUS.None
  frame(node, [rel(REL_WHEEL_HI_RES, 120)])
  await input.drain(state)
  assert.equal(core_buttons(client).length, 2, 'button events do not depend on keyboard focus')
})

const select_master_events = (state, client, major, window) => {
  const mask = (1 << XINPUT_EVENT.Motion) | (1 << XINPUT_EVENT.ButtonPress) | (1 << XINPUT_EVENT.ButtonRelease)
  send(
    state,
    client,
    request(major, XINPUT.XISelectEvents, [
      ...u32(window.id),
      ...u16(1),
      ...u16(0),
      ...u16(1),
      ...u16(1),
      ...u32(mask),
    ]),
  )
  client.out.length = 0
}

await test('a GTK-style XI2 client sees the scroll valuator motion and the wheel button events', async () => {
  const { node, input, state, client, window } = await setup()
  const major = send(state, client, request(CORE.QueryExtension, 0, named_body('XInputExtension'))).bytes[9]
  select_master_events(state, client, major, window)

  frame(node, [rel(REL_WHEEL_HI_RES, 120)])
  await input.drain(state)
  const motion = xi_motion(client)
  assert.ok(motion !== undefined, 'the client sees an XI2 Motion for scroll')
  const m = view(motion)
  assert.equal(m.getUint16(10, true), 2, 'deviceid is the master pointer')
  assert.equal(m.getUint16(52, true), 6, 'sourceid is the evdev slave')
  assert.equal(m.getUint32(24, true), window.id, 'the event window is the window under the pointer')
  assert.equal(m.getUint32(84, true), 1 << 2, 'the valuator mask names vertical scroll valuator 2')
  assert.equal(valuator_values(motion).get(2), -120, 'wheel up is -120: positive vertical scroll is down as in Xorg')
  const buttons = xi_events(client, XINPUT_EVENT.ButtonPress)
    .map((bytes) => view(bytes).getUint32(16, true))
  assert.deepEqual(buttons, [4], 'the legacy wheel button press is also delivered')
  assert.equal(xi_events(client, XINPUT_EVENT.ButtonRelease).length, 1)

  client.out.length = 0
  frame(node, [rel(REL_WHEEL_HI_RES, 120)])
  await input.drain(state)
  assert.equal(valuator_values(xi_motion(client)).get(2), -240, 'the scroll valuator accumulates absolute position')
  assert.equal(state.input.pointer.buttons, 0, 'no stuck wheel button')
})

await test('horizontal hi-res wheel updates valuator 3 and emits button 7', async () => {
  const { node, input, state, client, window } = await setup([REL_X, REL_Y, REL_HWHEEL, REL_HWHEEL_HI_RES])
  const major = send(state, client, request(CORE.QueryExtension, 0, named_body('XInputExtension'))).bytes[9]
  select_master_events(state, client, major, window)
  frame(node, [rel(REL_HWHEEL_HI_RES, 120)])
  await input.drain(state)
  const motion = xi_motion(client)
  assert.ok(motion !== undefined, 'a horizontal Motion is delivered')
  assert.equal(view(motion).getUint32(84, true), 1 << 3, 'the mask names horizontal valuator 3')
  assert.equal(valuator_values(motion).get(3), 120, 'REL_HWHEEL + is scroll right, positive as in Xorg')
  assert.deepEqual(
    xi_events(client, XINPUT_EVENT.ButtonPress)
      .map((bytes) => view(bytes).getUint32(16, true)),
    [7],
    'positive horizontal is button 7',
  )
  client.out.length = 0
  frame(node, [rel(REL_HWHEEL_HI_RES, -120)])
  await input.drain(state)
  assert.equal(valuator_values(xi_motion(client)).get(3), 0, 'scrolling left returns to the origin')
  assert.deepEqual(
    xi_events(client, XINPUT_EVENT.ButtonPress)
      .map((bytes) => view(bytes).getUint32(16, true)),
    [6],
    'negative horizontal is button 6',
  )
})

await test('wheel down gives button 5 and a positive vertical valuator', async () => {
  const { node, input, state, client, window } = await setup()
  const major = send(state, client, request(CORE.QueryExtension, 0, named_body('XInputExtension'))).bytes[9]
  select_master_events(state, client, major, window)
  frame(node, [rel(REL_WHEEL_HI_RES, -120)])
  await input.drain(state)
  assert.equal(valuator_values(xi_motion(client)).get(2), 120, 'positive vertical scroll is down as in Xorg')
  assert.deepEqual(
    xi_events(client, XINPUT_EVENT.ButtonPress)
      .map((bytes) => view(bytes).getUint32(16, true)),
    [5],
    'wheel down is button 5',
  )
  assert.equal(xi_events(client, XINPUT_EVENT.ButtonRelease).length, 1)
})

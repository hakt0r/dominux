// evdev-hotplug — new /dev/input nodes appear as XI2 slaves, removals emit
// hierarchy/device events, release held input and close the descriptor.

import { assert, test } from 'test:runner'
import { CORE } from 'rt:x11/server/protocol/opcodes.js'
import { XINPUT, XINPUT_EVENT } from 'rt:x11/server/protocol/xinput.js'
import { open_input } from '../src/backend/evdev.js'
import { open_client, request, send, u16, u32 } from './wire.js'
import { make_node, make_shim } from './fixtures/evdev-shim.js'

const ALL_DEVICES = 0
const HIERARCHY = 1 << 11
const DEVICE_CHANGED = 1 << 1
const BUTTON_PRESS = 1 << 4
const BUTTON_RELEASE = 1 << 5
const BTN_LEFT = 0x110
const REL_X = 0
const REL_Y = 1
const REL_HWHEEL = 6
const REL_WHEEL = 8
const REL_WHEEL_HI_RES = 11
const REL_HWHEEL_HI_RES = 12
const EV_KEY = 1
const EV_SYN = 0
const SYN_REPORT = 0

const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const evtype = (bytes) => view(bytes).getUint16(8, true)
const xi_events = (client, type) => client.out.filter((bytes) => bytes[0] === 35 && evtype(bytes) === type)

const major_of = (state, client) =>
  send(state, client, request(CORE.QueryExtension, 0, named_body('XInputExtension'))).bytes[9]

const named_body = (name) => {
  const bytes = [...new TextEncoder().encode(name)]
  return [...u16(bytes.length), ...u16(0), ...bytes]
}

const select = (state, client, major, mask) =>
  send(
    state,
    client,
    request(major, XINPUT.XISelectEvents, [
      ...u32(state.screen.root),
      ...u16(1),
      ...u16(0),
      ...u16(ALL_DEVICES),
      ...u16(1),
      ...u32(mask),
    ]),
  )

const query_device = (state, client, major, id) => {
  const reply = send(state, client, request(major, XINPUT.XIQueryDevice, [...u16(id), 0, 0])).bytes
  const v = view(reply)
  const nameLength = v.getUint16(40, true)
  return {
    count: v.getUint16(8, true),
    id: v.getUint16(32, true),
    use: v.getUint16(34, true),
    attachment: v.getUint16(36, true),
    classes: v.getUint16(38, true),
    name: new TextDecoder().decode(reply.subarray(44, 44 + nameLength)),
  }
}

const mouse_node = () =>
  make_node({
    name: 'USB Mouse',
    phys: 'usb-1',
    key_cap: [BTN_LEFT],
    rel_cap: [REL_X, REL_Y, REL_HWHEEL, REL_WHEEL, REL_WHEEL_HI_RES, REL_HWHEEL_HI_RES],
  })

const setup = async () => {
  const shim = make_shim()
  const paths = []
  const input = await open_input({
    shim,
    list_paths: () => paths,
    rescan_ms: 0,
    screenWidth: 1280,
    screenHeight: 800,
  })
  const { state, client } = open_client()
  const major = major_of(state, client)
  client.out.length = 0
  return { shim, paths, input, state, client, major }
}

await test('a hotplugged mouse appears as a real XI2 slave with hierarchy and device events', async () => {
  const { shim, paths, input, state, client, major } = await setup()
  select(state, client, major, HIERARCHY | DEVICE_CHANGED)
  client.out.length = 0
  await input.drain(state)
  assert.equal(state.input.devices.length, 4, 'no physical device yet')

  const node = mouse_node()
  shim.add_node('/dev/input/event9', node)
  paths.push('/dev/input/event9')
  await input.drain(state)

  const slave = state.input.devices.find((device) => device.id >= 6)
  assert.ok(slave !== undefined, 'the physical node became an XI2 slave')
  assert.equal(slave.id, 6, 'slaves start at 6 and never reuse 4/5')
  assert.equal(slave.use, 'slave')
  assert.equal(slave.type, 'pointer')
  assert.equal(slave.attachment, 2)
  assert.equal(slave.name, 'USB Mouse')
  assert.equal(slave.scrolls.length, 2, 'scroll classes were built')
  assert.equal(input.devices.length, 1)
  assert.equal(input.fds.length, 1, 'the poll fd list gained the new node')
  assert.equal(input.fds[0].fd, node.fd)

  const hierarchy = xi_events(client, XINPUT_EVENT.HierarchyChanged)
  assert.equal(hierarchy.length, 1, 'one HierarchyChanged event')
  const h = view(hierarchy[0])
  assert.equal(h.getUint32(16, true), (1 << 2) | (1 << 4) | (1 << 6), 'SlaveAdded | SlaveAttached | DeviceEnabled')
  assert.equal(h.getUint16(20, true), 1, 'one hierarchy info entry')
  assert.equal(h.getUint16(32, true), 6, 'info names the new slave')
  assert.equal(h.getUint16(34, true), 2, 'attached to the core pointer master')
  assert.equal(h.getUint32(32 + 8, true), (1 << 2) | (1 << 4) | (1 << 6), 'the info entry carries DeviceEnabled')

  const changed = xi_events(client, XINPUT_EVENT.DeviceChanged)
  assert.equal(changed.length, 1, 'one DeviceChanged event')
  const d = view(changed[0])
  assert.equal(d.getUint16(10, true), 2, 'DeviceChanged names the master')
  assert.equal(d.getUint16(18, true), 6, 'sourceid is the new slave')
  assert.equal(changed[0][20], 2, 'reason is XIDeviceChange')
  client.out.length = 0

  const queried = query_device(state, client, major, 6)
  assert.deepEqual([queried.count, queried.id, queried.use, queried.attachment, queried.name], [
    1,
    6,
    3,
    2,
    'USB Mouse',
  ], 'XIQueryDevice maps the slave back to its metadata')
  assert.ok(queried.classes >= 5, 'button, valuator and scroll classes are advertised')
})

await test('unplugging a device releases its held button, emits events and closes its fd', async () => {
  const { shim, paths, input, state, client, major } = await setup()
  const node = mouse_node()
  shim.add_node('/dev/input/event9', node)
  paths.push('/dev/input/event9')
  await input.drain(state)
  select(state, client, major, HIERARCHY | DEVICE_CHANGED | BUTTON_PRESS | BUTTON_RELEASE)
  client.out.length = 0

  node.push({ type: EV_KEY, code: BTN_LEFT, value: 1 }, { type: EV_SYN, code: SYN_REPORT, value: 0 })
  await input.drain(state)
  assert.equal(state.input.pointer.buttons & 2, 2, 'the button is held')
  client.out.length = 0

  const fd = node.fd
  shim.remove_node('/dev/input/event9')
  paths.length = 0
  await input.drain(state)

  assert.equal(state.input.pointer.buttons & 2, 0, 'the removed device released the held button')
  assert.equal(state.input.devices.some((device) => device.id === 6), false, 'the slave left the device tree')
  assert.equal(input.devices.length, 0, 'no devices remain')
  assert.equal(input.fds.length, 0, 'the poll fd list dropped the removed node')
  assert.equal(node.fd, -1)
  assert.equal(shim.openFds.size, 0, 'no descriptor leaked')
  assert.ok(shim.closed.includes(fd), 'the old descriptor was closed')

  const release = xi_events(client, XINPUT_EVENT.ButtonRelease)
  assert.equal(release.length, 1, 'the synthetic release reached XI2 clients')
  assert.equal(view(release[0]).getUint32(16, true), 1, 'button 1 was released')
  assert.equal(view(release[0]).getUint16(52, true), 6, 'the release carries the removed slave sourceid')

  const hierarchy = xi_events(client, XINPUT_EVENT.HierarchyChanged)
  assert.equal(hierarchy.length, 1)
  assert.equal(
    view(hierarchy[0]).getUint32(16, true),
    (1 << 3) | (1 << 5) | (1 << 7),
    'SlaveRemoved | SlaveDetached | DeviceDisabled',
  )
  assert.equal(xi_events(client, XINPUT_EVENT.DeviceChanged).length, 1, 'DeviceChanged accompanies removal')
})

await test('a read error removes the device, closes the fd and reopens a replaced node at the same path', async () => {
  const { shim, paths, input, state } = await setup()
  const node = mouse_node()
  shim.add_node('/dev/input/event9', node)
  paths.push('/dev/input/event9')
  await input.drain(state)
  assert.equal(input.devices.length, 1)
  const fd = node.fd
  node.read_errno = 19
  await input.drain(state)
  assert.equal(input.devices.length, 0, 'ENODEV removed the device')
  assert.equal(shim.openFds.size, 0, 'the fd was closed')
  assert.ok(shim.closed.includes(fd))

  const replacement = mouse_node()
  shim.add_node('/dev/input/event9', replacement)
  await input.drain(state)
  assert.equal(input.devices.length, 1, 'a replacement node at the same path is picked up')
  assert.equal(input.devices[0].name, 'USB Mouse', 'the reopened device is the new node')
  assert.equal(input.devices[0].fd, replacement.fd, 'the reopened device holds the replacement descriptor')
  assert.equal(shim.openFds.size, 1, 'no descriptor leaked')
})

await test('a node that cannot be opened is ignored without leaking a descriptor', async () => {
  const { shim, paths, input, state } = await setup()
  const node = make_node({ name: 'denied', open_fail: true })
  shim.add_node('/dev/input/event8', node)
  paths.push('/dev/input/event8')
  await input.drain(state)
  assert.equal(input.devices.length, 0)
  assert.equal(shim.openFds.size, 0)
  assert.equal(shim.closed.length, 0, 'nothing was opened, so nothing needed closing')
})

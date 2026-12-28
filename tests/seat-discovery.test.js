import { assert, test } from 'test:runner'
import {
  DEFAULT_SEAT,
  device_kind,
  discover_devices,
  group_devices,
  parse_udev_data,
  parse_udev_entry,
} from '../src/seat/discovery.js'

const card = (path, connectors = []) => ({ path, connectors, shared: false })

await test('parse_udev_data reads E: properties and the N: devnode fallback', () => {
  const props = parse_udev_data(
    '# comment\nE:ID_SEAT=seat1\nE:DEVNAME=/dev/input/event4\nE:ID_INPUT=1\nN:input/event4\n',
  )
  assert.equal(props.ID_SEAT, 'seat1')
  assert.equal(props.DEVNAME, '/dev/input/event4')
  assert.equal(props.ID_INPUT, '1')
  assert.equal(props.DEVNODE, 'input/event4')
  assert.deepEqual(parse_udev_data(null), {})
})

await test('parse_udev_entry classifies inputs and cards and defaults the seat', () => {
  const input = parse_udev_entry({ text: 'E:DEVNAME=/dev/input/event3\nE:ID_SEAT=seat1\n' })
  assert.equal(input.path, '/dev/input/event3')
  assert.equal(input.kind, 'input')
  assert.equal(input.seat, 'seat1')
  const fallback = parse_udev_entry({ text: 'N:input/event0\n' })
  assert.equal(fallback.path, '/dev/input/event0')
  assert.equal(fallback.seat, DEFAULT_SEAT)
  const card_entry = parse_udev_entry({ text: 'E:DEVNAME=/dev/dri/card0\n' })
  assert.equal(card_entry.kind, 'card')
  assert.equal(parse_udev_entry({ text: 'E:DEVNAME=/dev/dri/renderD128\n' }), null)
  assert.equal(parse_udev_entry({ text: 'E:ID_MODEL=thing\n' }), null)
  assert.equal(device_kind('/dev/input/event12'), 'input')
  assert.equal(device_kind('/dev/dri/card2'), 'card')
  assert.equal(device_kind('/dev/sda'), null)
})

await test('group_devices groups by ID_SEAT and sorts devices', () => {
  const groups = group_devices([
    { path: '/dev/input/event2', kind: 'input', seat: 'seat1', name: 'Mouse' },
    { path: '/dev/input/event0', kind: 'input', seat: 'seat0', name: 'Keyboard' },
    { path: '/dev/dri/card1', kind: 'card', seat: 'seat1', name: null },
    { path: '/dev/input/event1', kind: 'input', seat: 'seat0', name: 'Mouse' },
  ])
  assert.deepEqual(Object.keys(groups), ['seat0', 'seat1'])
  assert.deepEqual(groups.seat0.inputs, ['/dev/input/event0', '/dev/input/event1'])
  assert.deepEqual(groups.seat0.names, ['Keyboard', 'Mouse'])
  assert.deepEqual(groups.seat1.cards, ['/dev/dri/card1'])
})

const config = () => ({
  seats: {
    seat0: {
      cards: [card('/dev/dri/card0', ['DP-1'])],
      inputs: { seat: 'seat0', paths: [], names: [] },
    },
    seat1: {
      cards: [card('/dev/dri/card1', ['HDMI-A-1'])],
      inputs: { seat: 'seat1', paths: [], names: [] },
    },
  },
})

await test('discover_devices merges udev and sysfs readers and attaches logind', async () => {
  const result = await discover_devices(config(), {
    read_udev: async () => [
      { name: 'c13:64', text: 'E:DEVNAME=/dev/input/event0\nE:ID_SEAT=seat0\n' },
      { name: 'c13:65', text: 'E:DEVNAME=/dev/input/event1\nE:ID_SEAT=seat1\n' },
      { name: 'c226:0', text: 'E:DEVNAME=/dev/dri/card0\nE:ID_SEAT=seat0\n' },
      { name: 'c226:1', text: 'E:DEVNAME=/dev/dri/card1\nE:ID_SEAT=seat1\n' },
    ],
    read_sysfs: async () => ({
      inputs: [
        { path: '/dev/input/event0', name: 'Keyboard A' },
        { path: '/dev/input/event1', name: 'Keyboard B' },
      ],
      cards: [{ path: '/dev/dri/card0' }, { path: '/dev/dri/card1' }],
    }),
    read_logind: async () => ({
      seats: [
        { id: 'seat0', activeSession: 'c1', sessions: [{ id: 'c1', seat: 'seat0', vt: 1 }] },
        { id: 'seat1', activeSession: 'c2', sessions: [] },
      ],
    }),
  })
  assert.ok(result.ok)
  assert.deepEqual(result.seats.seat0.inputs, ['/dev/input/event0'])
  assert.deepEqual(result.seats.seat0.names, ['Keyboard A'])
  assert.deepEqual(result.seats.seat0.cards, ['/dev/dri/card0'])
  assert.deepEqual(result.seats.seat1.inputs, ['/dev/input/event1'])
  assert.deepEqual(result.seats.seat1.cards, ['/dev/dri/card1'])
  assert.equal(result.seats.seat1.logind.activeSession, 'c2')
  assert.deepEqual(result.discovered.seat0.cards, ['/dev/dri/card0'])
  assert.equal(result.logind.seats.length, 2)
})

await test('missing ID_SEAT defaults to seat0 and an unconfigured seat becomes synthetic', async () => {
  const result = await discover_devices(config(), {
    read_udev: async () => [
      { name: 'a', text: 'E:DEVNAME=/dev/input/event7\n' },
      { name: 'b', text: 'E:DEVNAME=/dev/input/event8\nE:ID_SEAT=seat9\n' },
    ],
    read_sysfs: async () => ({ inputs: [], cards: [] }),
    read_logind: async () => null,
  })
  assert.ok(result.ok)
  assert.deepEqual(result.seats.seat0.inputs, ['/dev/input/event7'])
  assert.equal(result.seats.seat9.configured, false)
  assert.deepEqual(result.seats.seat9.inputs, ['/dev/input/event8'])
})

await test('explicit config paths and names override ID_SEAT assignment', async () => {
  const raw = {
    seats: {
      seat0: {
        cards: [card('/dev/dri/card0', ['DP-1'])],
        inputs: { seat: 'seat0', paths: ['/dev/input/event1'], names: [] },
      },
      seat1: {
        cards: [card('/dev/dri/card1', ['HDMI-A-1'])],
        inputs: { seat: 'seat1', paths: [], names: ['Special Keyboard'] },
      },
    },
  }
  const result = await discover_devices(raw, {
    read_udev: async () => [
      { name: 'a', text: 'E:DEVNAME=/dev/input/event0\nE:ID_SEAT=seat0\n' },
      { name: 'b', text: 'E:DEVNAME=/dev/input/event1\nE:ID_SEAT=seat1\n' },
      { name: 'c', text: 'E:DEVNAME=/dev/input/event2\nE:ID_SEAT=seat0\n' },
      { name: 'd', text: 'E:DEVNAME=/dev/dri/card1\nE:ID_SEAT=seat0\n' },
    ],
    read_sysfs: async () => ({
      inputs: [
        { path: '/dev/input/event0', name: 'Keyboard A' },
        { path: '/dev/input/event1', name: 'Keyboard B' },
        { path: '/dev/input/event2', name: 'Special Keyboard' },
      ],
      cards: [],
    }),
    read_logind: async () => null,
  })
  assert.ok(result.ok)
  assert.deepEqual(result.seats.seat0.inputs, ['/dev/input/event1'])
  assert.deepEqual(result.seats.seat1.inputs, ['/dev/input/event2'])
  assert.deepEqual(result.seats.seat1.names, ['Special Keyboard'])
  assert.deepEqual(result.seats.seat1.cards, ['/dev/dri/card1'])
})

await test('explicit paths are kept even when hardware is absent and readers degrade', async () => {
  const raw = {
    seats: {
      seat0: {
        cards: [card('/dev/dri/card0', ['DP-1'])],
        inputs: { seat: 'seat0', paths: ['/dev/input/event9'], names: ['Missing Keyboard'] },
      },
    },
  }
  const result = await discover_devices(raw, {
    read_udev: async () => {
      throw new Error('no udev')
    },
    read_sysfs: async () => ({
      inputs: [{ path: '/dev/input/event0', name: 'Keyboard' }],
      cards: [{ path: '/dev/dri/card0' }],
    }),
    read_logind: async () => {
      throw new Error('no logind')
    },
  })
  assert.ok(result.ok)
  assert.deepEqual(result.seats.seat0.inputs, ['/dev/input/event9'])
  assert.deepEqual(result.seats.seat0.names, ['Missing Keyboard'])
  assert.equal(result.logind, null)
})

await test('sysfs-only devices default to seat0 and udev names fall back to ID_MODEL', async () => {
  const result = await discover_devices(config(), {
    read_udev: async () => ({ 'c13:64': 'E:DEVNAME=/dev/input/event0\nE:ID_MODEL=Model_Keyboard\n' }),
    read_sysfs: async () => ({
      inputs: ['/dev/input/event5'],
      cards: [{ path: '/dev/dri/card0', seat: 'seat1' }],
    }),
    read_logind: async () => null,
  })
  assert.ok(result.ok)
  assert.deepEqual(result.seats.seat0.names, ['Model_Keyboard'])
  assert.ok(result.seats.seat0.inputs.includes('/dev/input/event5'))
  assert.deepEqual(result.seats.seat1.cards, ['/dev/dri/card1'])
  assert.equal(result.seats.seat1.udevSeat, 'seat1')
})

await test('invalid config returns errors before reading devices', async () => {
  const result = await discover_devices({ seats: { seat0: { display: -1 } } }, {
    read_udev: async () => [],
    read_sysfs: async () => ({}),
    read_logind: async () => null,
  })
  assert.equal(result.ok, false)
  assert.ok(result.errors[0].includes('display'))
})

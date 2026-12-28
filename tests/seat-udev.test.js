import { assert, test } from 'test:runner'
import {
  create_uevent_debouncer,
  decode_uevent,
  DEFAULT_DEBOUNCE_MS,
  DEFAULT_SEAT,
  device_kind,
  DRM_SYSFS_DIR,
  group_devices,
  id_input_properties,
  INPUT_SYSFS_DIR,
  NETLINK_KOBJECT_UEVENT,
  parse_devnum_name,
  parse_udev_data,
  parse_udev_entry,
  read_sysfs_cards,
  read_sysfs_devices,
  read_sysfs_inputs,
  read_udev_data,
  UDEV_DATA_DIR,
  uevent_key,
  unescape_udev_value,
} from '../src/seat/udev.js'

const encoder = new TextEncoder()

await test('udev property lines unescape values and ignore non-property lines', () => {
  assert.equal(unescape_udev_value(String.raw`a\x20b\nc\\d`), 'a b\nc\\d')
  assert.equal(unescape_udev_value(String.raw`\x2d\x3a`), '-:')
  assert.equal(unescape_udev_value('keep\\'), 'keep\\')
  assert.equal(unescape_udev_value(String.raw`\q`), 'q')
  assert.equal(unescape_udev_value(null), '')

  const text = [
    '# comment',
    'E:ID_SEAT=seat1',
    'E:DEVNAME=/dev/input/event4',
    'E:DEVTYPE=input',
    'E:ID_INPUT=1',
    'E:ID_INPUT_KEY=1',
    'E:ID_INPUT_KEYBOARD=1',
    'E:ID_PATH=pci-0000:00:14.0-usb-0:1.0',
    String.raw`E:ID_MODEL=My\x20Keyboard`,
    String.raw`E:NAME=Key\x2dBoard`,
    'E:MAJOR=13',
    'E:MINOR=64',
    'N:input/event4',
    'I:12345',
    'S:input/by-id/usb-123-event-kbd',
    'E:broken',
    '',
  ].join('\n')
  const props = parse_udev_data(text)
  assert.equal(props.ID_SEAT, 'seat1')
  assert.equal(props.DEVNAME, '/dev/input/event4')
  assert.equal(props.DEVTYPE, 'input')
  assert.equal(props.ID_INPUT, '1')
  assert.equal(props.ID_PATH, 'pci-0000:00:14.0-usb-0:1.0')
  assert.equal(props.ID_MODEL, 'My Keyboard')
  assert.equal(props.NAME, 'Key-Board')
  assert.equal(props.MAJOR, '13')
  assert.equal(props.MINOR, '64')
  assert.equal(props.DEVNODE, 'input/event4')
  assert.deepEqual(parse_udev_data(null), {})
})

await test('udev entries extract seat, type, path, input flags and device numbers', () => {
  const entry = parse_udev_entry({
    text: [
      'E:DEVNAME=/dev/input/event4',
      'E:ID_SEAT=seat1',
      'E:DEVTYPE=input',
      'E:ID_INPUT=1',
      'E:ID_INPUT_KEY=1',
      'E:ID_INPUT_KEYBOARD=1',
      'E:ID_PATH=platform-i8042-serio-0',
      String.raw`E:NAME=Key\x2dBoard`,
      'E:MAJOR=13',
      'E:MINOR=64',
    ].join('\n'),
  })
  assert.equal(entry.path, '/dev/input/event4')
  assert.equal(entry.kind, 'input')
  assert.equal(entry.seat, 'seat1')
  assert.equal(entry.name, 'Key-Board')
  assert.equal(entry.devtype, 'input')
  assert.equal(entry.idPath, 'platform-i8042-serio-0')
  assert.equal(entry.major, 13)
  assert.equal(entry.minor, 64)
  assert.deepEqual(entry.idInput, {
    ID_INPUT: '1',
    ID_INPUT_KEY: '1',
    ID_INPUT_KEYBOARD: '1',
  })
  const input_flags = id_input_properties({ ID_SEAT: 'seat0', ID_MODEL: 'x', ID_INPUT_MOUSE: '1' })
  assert.deepEqual(input_flags, { ID_INPUT_MOUSE: '1' })

  const fallback = parse_udev_entry({ text: 'N:input/event7\nE:ID_MODEL=Fallback Mouse\n' })
  assert.equal(fallback.path, '/dev/input/event7')
  assert.equal(fallback.seat, DEFAULT_SEAT)
  assert.equal(fallback.name, 'Fallback Mouse')
  const card = parse_udev_entry({ text: 'E:DEVNAME=/dev/dri/card1\nE:ID_SEAT=seat2\n' })
  assert.equal(card.kind, 'card')
  assert.equal(card.seat, 'seat2')
  assert.equal(parse_udev_entry({ text: 'E:DEVNAME=/dev/dri/renderD128\n' }), null)
  assert.equal(parse_udev_entry({ text: 'E:ID_MODEL=nothing\n' }), null)
  assert.equal(device_kind('/dev/input/event12'), 'input')
  assert.equal(device_kind('/dev/dri/card2'), 'card')
  assert.equal(device_kind('/dev/sda'), null)
})

await test('devnum database names decode major and minor', () => {
  assert.deepEqual(parse_devnum_name('c13:64'), { type: 'char', major: 13, minor: 64 })
  assert.deepEqual(parse_devnum_name('b8:0'), { type: 'block', major: 8, minor: 0 })
  assert.equal(parse_devnum_name('a1:2'), null)
  assert.equal(parse_devnum_name(null), null)
  assert.equal(NETLINK_KOBJECT_UEVENT, 15)
})

await test('group_devices groups parsable input and card entries by seat', () => {
  const devices = [
    parse_udev_entry({ text: 'E:DEVNAME=/dev/input/event2\nE:ID_SEAT=seat1\nE:ID_MODEL=Mouse\n' }),
    parse_udev_entry({ text: 'E:DEVNAME=/dev/input/event0\nE:ID_SEAT=seat0\nE:ID_MODEL=Keyboard\n' }),
    parse_udev_entry({ text: 'E:DEVNAME=/dev/dri/card1\nE:ID_SEAT=seat1\n' }),
    parse_udev_entry({ text: 'E:DEVNAME=/dev/input/event1\n' }),
  ]
  const grouped = group_devices(devices)
  assert.deepEqual(Object.keys(grouped), ['seat0', 'seat1'])
  assert.deepEqual(grouped.seat0.inputs, ['/dev/input/event0', '/dev/input/event1'])
  assert.deepEqual(grouped.seat0.names, ['Keyboard'])
  assert.deepEqual(grouped.seat1.cards, ['/dev/dri/card1'])
  assert.deepEqual(grouped.seat1.inputs, ['/dev/input/event2'])
  assert.deepEqual(grouped.seat1.names, ['Mouse'])
})

const sysfs_io = () => ({
  readDir: async (path) => {
    if (path === INPUT_SYSFS_DIR) {
      return [{ name: 'event1' }, { name: 'event0' }, { name: 'mouse0' }, { name: 'eventX' }]
    }
    if (path === DRM_SYSFS_DIR) {
      return [{ name: 'card1' }, { name: 'card0' }, { name: 'card0-DP-1' }, { name: 'renderD128' }]
    }
    throw new Error('ENOENT')
  },
  readFile: async (path) => {
    if (path === `${INPUT_SYSFS_DIR}/event0/device/name`) return 'Keyboard\n'
    throw new Error('ENOENT')
  },
})

await test('sysfs input and card readers use only the injected filesystem', async () => {
  const io = sysfs_io()
  const inputs = await read_sysfs_inputs(io)
  assert.deepEqual(inputs, [
    { path: '/dev/input/event0', name: 'Keyboard' },
    { path: '/dev/input/event1', name: null },
  ])
  const cards = await read_sysfs_cards(io)
  assert.deepEqual(cards, [{ path: '/dev/dri/card0' }, { path: '/dev/dri/card1' }])
  const all = await read_sysfs_devices(io)
  assert.deepEqual(all.inputs, inputs)
  assert.deepEqual(all.cards, cards)
  const empty = await read_sysfs_devices({
    readDir: async () => {
      throw new Error('ENOENT')
    },
    readFile: async () => {
      throw new Error('ENOENT')
    },
  })
  assert.deepEqual(empty, { inputs: [], cards: [] })
})

await test('udev database reader filters device files and tolerates unreadable entries', async () => {
  const seen = []
  const io = {
    readDir: async (dir) => {
      seen.push(dir)
      return [{ name: 'c13:64' }, { name: 'b8:0' }, { name: '+input:input5' }, { name: 'not-a-device' }]
    },
    readFile: async (path) => {
      if (path.endsWith('c13:64')) return 'E:ID_SEAT=seat1\n'
      throw new Error('EACCES')
    },
  }
  const entries = await read_udev_data(io)
  assert.deepEqual(seen, [UDEV_DATA_DIR])
  assert.deepEqual(entries, [{ name: 'c13:64', text: 'E:ID_SEAT=seat1\n' }])
  const custom = await read_udev_data(io, '/custom/udev')
  assert.equal(seen[1], '/custom/udev')
  assert.equal(custom.length, 1)
})

await test('decode_uevent parses NUL separated kernel events and rejects malformed input', () => {
  const message = [
    'add@/devices/virtual/input/input5',
    'ACTION=add',
    'DEVPATH=/devices/virtual/input/input5',
    'SUBSYSTEM=input',
    'SEQNUM=1234',
    'MAJOR=13',
    'MINOR=65',
    'DEVNAME=input/event5',
    'DEVTYPE=input',
    'ID_INPUT=1',
  ].join('\0')
  const event = decode_uevent(encoder.encode(`${message}\0\0`))
  assert.equal(event instanceof Error, false)
  assert.equal(event.action, 'add')
  assert.equal(event.subsystem, 'input')
  assert.equal(event.devpath, '/devices/virtual/input/input5')
  assert.equal(event.seqnum, 1234)
  assert.equal(event.major, 13)
  assert.equal(event.minor, 65)
  assert.equal(event.devname, 'input/event5')
  assert.equal(event.devtype, 'input')
  assert.equal(event.properties.ID_INPUT, '1')

  const plain = decode_uevent('ACTION=remove\0DEVPATH=/devices/x\0')
  assert.equal(plain.action, 'remove')
  assert.equal(plain.devpath, '/devices/x')
  assert.equal(plain.seqnum, null)
  assert.equal(plain.major, null)
  assert.ok(decode_uevent(42) instanceof Error)
  assert.ok(decode_uevent('') instanceof Error)
  assert.ok(decode_uevent('\0\0') instanceof Error)
  assert.ok(decode_uevent(new Uint8Array(0)) instanceof Error)
})

await test('uevent debouncer coalesces by device and flushes due events deterministically', () => {
  assert.equal(DEFAULT_DEBOUNCE_MS, 200)
  assert.equal(uevent_key({ devpath: '/a' }), '/a')
  assert.equal(uevent_key({ devname: 'input/event0' }), 'input/event0')
  assert.equal(uevent_key({ subsystem: 'input', action: 'add' }), 'input:add')

  let clock = 1000
  const debouncer = create_uevent_debouncer({ window_ms: 50, now: () => clock })
  const first = { devpath: '/devices/a', action: 'add' }
  const second = { devpath: '/devices/a', action: 'change' }
  const third = { devpath: '/devices/b', action: 'add' }
  const pushed = debouncer.push(first)
  assert.equal(pushed.dueAt, 1050)
  clock = 1020
  const replaced = debouncer.push(second)
  assert.equal(replaced.event, second)
  assert.equal(replaced.dueAt, 1050)
  debouncer.push(third)
  assert.equal(debouncer.size(), 2)

  const pending = debouncer.pending(1030)
  assert.deepEqual(pending.map((entry) => [entry.key, entry.remainingMs]), [['/devices/a', 20], ['/devices/b', 40]])
  assert.deepEqual(debouncer.flush(1049), [])
  assert.deepEqual(debouncer.flush(1050), [second])
  assert.equal(debouncer.size(), 1)
  assert.deepEqual(debouncer.flush(1069), [])
  assert.deepEqual(debouncer.flush(1070), [third])
  assert.equal(debouncer.size(), 0)

  const immediate = create_uevent_debouncer({ window_ms: 0, now: () => 5 })
  immediate.push(first)
  assert.deepEqual(immediate.flush(), [first])
  immediate.push(first)
  immediate.clear()
  assert.equal(immediate.size(), 0)
})

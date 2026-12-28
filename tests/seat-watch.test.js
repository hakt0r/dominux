import { assert, test } from 'test:runner'
import { create_seat_watcher, discover_seat_scope, server_seat_config } from '../src/seat/watch.js'
import { start_seat_discovery, stop_seat_discovery, tick_seat_discovery } from '../src/server/discovery.js'
import { build_plan } from '../src/seat/plan.js'
import { probe_seats } from '../src/seat/probe.js'

const encoder = new TextEncoder()
const uevent = (action, devpath, extra = []) =>
  encoder.encode(
    [
      `${action}@${devpath}`,
      `ACTION=${action}`,
      `DEVPATH=${devpath}`,
      ...extra,
    ].join('\0') + '\0',
  )

const fake_transport = (messages = []) => {
  const state = { queue: [...messages], fd: 12, closed: [] }
  return {
    state,
    open: async () => state.fd,
    bind: async () => null,
    recv: async () => (state.queue.length === 0 ? null : state.queue.shift()),
    close: async (fd) => {
      state.closed.push(fd)
      return null
    },
  }
}

const readers = (udev = [], sysfs = { inputs: [], cards: [] }) => ({
  read_udev: async () => udev,
  read_sysfs: async () => sysfs,
  read_logind: async () => null,
})

const config = () => ({
  seats: {
    seat0: { cards: [], inputs: { seat: 'seat0', paths: [], names: [] } },
    seat1: { cards: [], inputs: { seat: 'seat1', paths: [], names: [] } },
  },
})

await test('a server config becomes a scoped seat-discovery config', () => {
  const scoped = server_seat_config({
    seat: 'seat1',
    cards: ['/dev/dri/card1', 'not-a-card'],
    input: ['/dev/input/event2', 'Keyboard B'],
  })
  assert.equal(scoped.seats.seat1.inputs.seat, 'seat1')
  assert.deepEqual(scoped.seats.seat1.inputs.paths, ['/dev/input/event2'])
  assert.deepEqual(scoped.seats.seat1.inputs.names, ['Keyboard B'])
  assert.deepEqual(scoped.seats.seat1.cards, [{ path: '/dev/dri/card1', connectors: [], shared: false }])
  const fallback = server_seat_config({ card: '/dev/dri/card0' })
  assert.deepEqual(fallback.seats.seat0.cards.map((card) => card.path), ['/dev/dri/card0'])
})

await test('the watcher rescans on debounced ID_SEAT uevents and reports changes', async () => {
  let udev = [
    { name: 'a', text: 'E:DEVNAME=/dev/input/event0\nE:ID_SEAT=seat0\n' },
    { name: 'b', text: 'E:DEVNAME=/dev/dri/card0\nE:ID_SEAT=seat0\n' },
  ]
  const transport = fake_transport([
    uevent('add', '/devices/input/input1', ['SUBSYSTEM=input', 'DEVNAME=input/event1', 'SEQNUM=4']),
  ])
  let clock = 100
  const changes = []
  const watcher = create_seat_watcher({
    config: config(),
    transport,
    ...readers(),
    read_udev: async () => udev,
    read_sysfs: async () => ({ inputs: [], cards: [] }),
    now: () => clock,
    window_ms: 200,
    on_change: (result, events) => changes.push({ result, events }),
  })
  const started = await watcher.start()
  assert.equal(started.ok, true)
  assert.equal(started.fd, 12)
  assert.equal(changes.length, 1, 'the initial discovery is reported')
  assert.deepEqual(changes[0].result.seats.seat0.inputs, ['/dev/input/event0'])
  assert.deepEqual(changes[0].result.seats.seat0.cards, ['/dev/dri/card0'])

  udev = [
    ...udev,
    { name: 'c', text: 'E:DEVNAME=/dev/input/event1\nE:ID_SEAT=seat1\n' },
  ]
  const raw = await watcher.tick()
  assert.equal(raw.ok, true)
  assert.equal(raw.received, 1)
  assert.equal(changes.length, 1, 'the change waits for the debounce window')
  assert.equal(watcher.wait_ms(), 200)
  clock = 300
  await watcher.tick()
  assert.equal(changes.length, 2)
  assert.deepEqual(changes[1].result.seats.seat1.inputs, ['/dev/input/event1'])
  assert.equal(changes[1].events.length, 1)
  await watcher.stop()
  assert.deepEqual(transport.state.closed, [12])
})

await test('discover_seat_scope merges udev and sysfs into per-seat device lists', async () => {
  const result = await discover_seat_scope(
    config(),
    readers([
      { name: 'a', text: 'E:DEVNAME=/dev/input/event0\nE:ID_SEAT=seat0\n' },
      { name: 'b', text: 'E:DEVNAME=/dev/input/event1\nE:ID_SEAT=seat1\n' },
      { name: 'c', text: 'E:DEVNAME=/dev/dri/card1\nE:ID_SEAT=seat1\n' },
    ], { inputs: [{ path: '/dev/input/event0', name: 'Keyboard A' }], cards: [] }),
  )
  assert.equal(result.ok, true)
  assert.deepEqual(result.seats.seat0.inputs, ['/dev/input/event0'])
  assert.deepEqual(result.seats.seat0.names, ['Keyboard A'])
  assert.deepEqual(result.seats.seat1.cards, ['/dev/dri/card1'])
  const error = await discover_seat_scope({ seats: { seat0: { display: -1 } } })
  assert.equal(error.ok, false)
})

await test('the server attaches a live watcher and records the seat devices on state', async () => {
  const state = {}
  const watcher = await start_seat_discovery(state, { seat: 'seat1', cards: ['/dev/dri/card1'] }, {
    transport: fake_transport(),
    ...readers([
      { name: 'a', text: 'E:DEVNAME=/dev/input/event0\nE:ID_SEAT=seat0\n' },
      { name: 'b', text: 'E:DEVNAME=/dev/input/event5\nE:ID_SEAT=seat1\n' },
    ], { inputs: [], cards: [{ path: '/dev/dri/card1' }] }),
  })
  assert.ok(watcher !== null)
  assert.equal(state.seatDiscovery, watcher)
  assert.deepEqual(state.seatDevices.inputs, ['/dev/input/event5'])
  assert.deepEqual(state.seatDevices.cards, ['/dev/dri/card1'])
  assert.equal(state.seatDevices.udevSeat, 'seat1')
  assert.equal(typeof (await tick_seat_discovery(state, 1000)).ok, 'boolean')
  await stop_seat_discovery(state)
  assert.equal(state.seatDiscovery, null)
})

await test('the DM plan fills empty seat scopes from ID_SEAT discovery but keeps explicit config', () => {
  const raw = {
    seats: {
      seat0: { display: 1, vt: 1, cards: [], inputs: { seat: 'seat0', paths: [], names: [] } },
      seat1: { display: 2, vt: 2, vtMode: 'seat', cards: [], inputs: { seat: 'seat1', paths: [], names: [] } },
    },
  }
  const discovered = {
    seat0: { cards: ['/dev/dri/card0'], inputs: ['/dev/input/event0'], names: ['Keyboard A'] },
    seat1: { cards: [], inputs: ['/dev/input/event1'], names: [] },
  }
  const planned = build_plan(raw, { roots: { stateDir: '/state', runDir: '/run' }, probe: { discovered } })
  assert.ok(planned.ok)
  assert.equal(planned.plans[0].server.env.DOMINUX_SEAT_CARDS, '/dev/dri/card0')
  assert.equal(planned.plans[0].server.env.DOMINUX_SEAT_INPUTS, '/dev/input/event0,Keyboard A')
  assert.equal(planned.plans[1].server.env.DOMINUX_SEAT_INPUTS, '/dev/input/event1')
  assert.equal(planned.plans[1].server.env.DOMINUX_SEAT_CARDS, undefined)

  const explicit = build_plan({
    seats: {
      seat0: {
        cards: [{ path: '/dev/dri/card7', connectors: [] }],
        inputs: { paths: ['/dev/input/event9'], names: [] },
      },
    },
  }, { roots: { stateDir: '/state', runDir: '/run' }, probe: { discovered } })
  assert.ok(explicit.ok)
  assert.equal(explicit.plans[0].server.env.DOMINUX_SEAT_CARDS, '/dev/dri/card7')
  assert.equal(explicit.plans[0].server.env.DOMINUX_SEAT_INPUTS, '/dev/input/event9')
})

await test('probe_seats includes discovered ID_SEAT device groups', async () => {
  const io = {
    readDir: async (path) => {
      if (path === '/run/seats') return []
      if (path === '/tmp/locks') return []
      if (path === '/tmp/sockets') return []
      if (path === '/run/udev/data') return [{ name: 'c13:64' }]
      throw new Error('ENOENT')
    },
    readFile: async (path) => {
      if (path === '/run/udev/data/c13:64') return 'E:DEVNAME=/dev/input/event4\nE:ID_SEAT=seat2\n'
      throw new Error('ENOENT')
    },
  }
  const probe = await probe_seats({
    runDir: '/run',
    lockDir: '/tmp/locks',
    socketDir: '/tmp/sockets',
    io,
    read_sysfs: async () => ({ inputs: [], cards: [] }),
  })
  assert.deepEqual(probe.discovered.seat2.inputs, ['/dev/input/event4'])
})

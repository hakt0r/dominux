import { assert, test } from 'test:runner'
import { default_config, DEFAULT_CONFIG_PATH, DEFAULT_SEAT_ID, load_config, parse_config } from '../src/seat/config.js'
import { validate_config } from '../src/seat/model.js'

const valid_text = JSON.stringify({
  seats: {
    seat0: {
      display: 1,
      vt: 1,
      cards: [{ path: '/dev/dri/card0', connectors: ['DP-1'] }],
    },
    seat1: {
      display: 2,
      vt: 2,
      vtMode: 'seat',
      cards: [{ path: '/dev/dri/card1', connectors: ['HDMI-A-1'] }],
      profile: 'minimal',
      dm: false,
    },
  },
})

await test('default_config is a valid single-seat seat0 fallback', () => {
  assert.equal(DEFAULT_CONFIG_PATH, '/etc/dominux/seats.json')
  assert.equal(DEFAULT_SEAT_ID, 'seat0')
  const config = default_config()
  assert.deepEqual(Object.keys(config.seats), ['seat0'])
  const validated = validate_config(config)
  assert.ok(validated.ok)
  assert.equal(validated.config.seats.seat0.display, null)
  assert.equal(validated.config.seats.seat0.vt, null)
  assert.equal(validated.config.seats.seat0.vtMode, 'handover')
  assert.equal(validated.config.seats.seat0.inputs.seat, 'seat0')
  assert.equal(validated.config.seats.seat0.inputs.paths.length, 0)
  assert.equal(validated.config.seats.seat0.cards.length, 0)
  assert.equal(validated.config.seats.seat0.profile, 'dominux')
  assert.equal(validated.config.seats.seat0.dm, true)
  assert.equal(validated.config.seats.seat0.lease, null)
})

await test('parse_config normalizes valid JSON and reports JSON or validation errors', () => {
  const parsed = parse_config(valid_text)
  assert.ok(parsed.ok)
  assert.equal(parsed.config.seats.seat0.vtMode, 'handover')
  assert.equal(parsed.config.seats.seat0.profile, 'dominux')
  assert.equal(parsed.config.seats.seat1.vtMode, 'seat')
  assert.equal(parsed.config.seats.seat1.profile, 'minimal')
  assert.equal(parsed.config.seats.seat1.dm, false)

  assert.deepEqual(parse_config(null), { ok: false, errors: ['seats config text must be a string'] })
  const broken = parse_config('{bad')
  assert.equal(broken.ok, false)
  assert.ok(broken.errors[0].includes('invalid seats JSON'))

  const duplicate = parse_config(JSON.stringify({
    seats: {
      seat0: { display: 1, vt: 1 },
      seat1: { display: 1, vt: 1 },
    },
  }))
  assert.equal(duplicate.ok, false)
  assert.ok(duplicate.errors.some((error) => error.includes('display 1')))
  assert.ok(duplicate.errors.some((error) => error.includes('vt 1')))

  const no_seats = parse_config('{}')
  assert.equal(no_seats.ok, false)
  assert.ok(no_seats.errors.some((error) => error.includes('seats')))
})

await test('load_config reads through injected io and marks the source', async () => {
  const reads = []
  const loaded = await load_config('/tmp/seats.json', {
    read: async (path, options) => {
      reads.push([path, options])
      return valid_text
    },
  })
  assert.ok(loaded.ok)
  assert.equal(loaded.defaulted, false)
  assert.equal(loaded.path, '/tmp/seats.json')
  assert.equal(loaded.config.seats.seat1.profile, 'minimal')
  assert.deepEqual(reads, [['/tmp/seats.json', { encoding: 'utf8' }]])
})

await test('load_config falls back to one seat when the file is missing', async () => {
  const with_code = await load_config('/missing.json', {
    read: async () => {
      const error = new Error('no such file')
      error.code = 'ENOENT'
      throw error
    },
  })
  assert.ok(with_code.ok)
  assert.equal(with_code.defaulted, true)
  assert.equal(with_code.path, '/missing.json')
  assert.deepEqual(Object.keys(with_code.config.seats), ['seat0'])

  const with_message = await load_config('/missing.json', {
    read: async () => {
      throw new Error('open /missing.json: ENOENT no such file or directory')
    },
  })
  assert.equal(with_message.ok, true)
  assert.equal(with_message.defaulted, true)
})

await test('load_config normalizes per-seat descriptors and rejects unleased shared cards', async () => {
  const loaded = await load_config('/etc/dominux/seats.json', {
    read: async () =>
      JSON.stringify({
        seats: {
          seat0: { display: 1, vt: 1, cards: [{ path: '/dev/dri/card0', connectors: ['DP-1'] }] },
          seat1: {
            display: 2,
            vt: 2,
            vtMode: 'seat',
            cards: [{ path: '/dev/dri/card1', connectors: ['HDMI-A-1'], shared: true }],
            inputs: { seat: 'seat1', paths: ['/dev/input/event3'], names: ['Keyboard B'] },
            profile: 'minimal',
            lease: { enabled: true },
          },
        },
      }),
  })
  assert.ok(loaded.ok)
  assert.equal(loaded.config.seats.seat1.inputs.seat, 'seat1')
  assert.deepEqual(loaded.config.seats.seat1.inputs.paths, ['/dev/input/event3'])
  assert.deepEqual(loaded.config.seats.seat1.lease, { enabled: true })
  assert.equal(loaded.config.seats.seat1.cards[0].shared, true)

  const unleased = await load_config('/etc/dominux/seats.json', {
    read: async () =>
      JSON.stringify({
        seats: {
          seat0: { display: 1, cards: [{ path: '/dev/dri/card0', connectors: ['DP-1'] }] },
          seat1: { display: 2, cards: [{ path: '/dev/dri/card0', connectors: ['DP-1'], shared: true }] },
        },
      }),
  })
  assert.equal(unleased.ok, false)
  assert.ok(unleased.errors.some((error) => error.includes('without a lease')))
  assert.ok(unleased.errors.some((error) => error.includes('connector')))
})

await test('load_config keeps non-missing read errors and malformed configs as errors', async () => {
  const denied = await load_config('/etc/dominux/seats.json', {
    read: async () => {
      const error = new Error('permission denied')
      error.code = 'EACCES'
      throw error
    },
  })
  assert.equal(denied.ok, false)
  assert.ok(denied.errors[0].includes('cannot read /etc/dominux/seats.json'))
  assert.ok(denied.errors[0].includes('permission denied'))

  const broken = await load_config('/tmp/seats.json', { read: async () => '{bad' })
  assert.equal(broken.ok, false)
  assert.ok(broken.errors[0].includes('invalid seats JSON'))

  const invalid = await load_config('/tmp/seats.json', {
    read: async () => JSON.stringify({ seats: { seat0: { cards: [{ path: '/dev/sda' }] } } }),
  })
  assert.equal(invalid.ok, false)
  assert.ok(invalid.errors.some((error) => error.includes('path must be')))
})

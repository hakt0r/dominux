// audio hotplug — injectable sysfs card scan and debounced rescan dispatch.

import { assert, test } from 'test:runner'
import { create_hotplug, scan_sysfs_sound } from '../src/audio/hotplug.js'

const fake_io = (ids) => ({
  readDir: async (path) => {
    assert.equal(path, '/sys/class/sound')
    return ['controlC0', 'pcmC0D0p', ...Object.keys(ids)]
  },
  readFile: async (path) => {
    const match = /card(\d+)\/id$/.exec(path)
    if (match === null) throw new Error(`unexpected ${path}`)
    const id = ids[`card${match[1]}`]
    if (id === undefined) throw new Error('ENOENT')
    return `${id}\n`
  },
})

test('scan_sysfs_sound reads card ids and sorts by card number', async () => {
  const found = await scan_sysfs_sound({
    root: '/sys/class/sound',
    io: fake_io({ card1: 'HDMI', card0: 'PCH', card2: 'USB' }),
  })
  assert.deepEqual(found, [
    { card: 0, id: 'PCH' },
    { card: 1, id: 'HDMI' },
    { card: 2, id: 'USB' },
  ])
  const empty = await scan_sysfs_sound({
    io: {
      readDir: async () => {
        throw new Error('ENOENT')
      },
      readFile: async () => '',
    },
  })
  assert.deepEqual(empty, [])
})

test('create_hotplug dispatches one rescan when the card signature changes and debounces', async () => {
  let cards = [{ card: 0, id: 'PCH' }]
  const events = []
  const service = {
    rescan: async () => {
      events.push('rescan')
      return null
    },
  }
  const hotplug = create_hotplug({
    scan: () => cards,
    interval_ms: 100,
  })
  await hotplug.poll(service, 0)
  assert.equal(events.length, 0)
  cards = [{ card: 0, id: 'PCH' }, { card: 1, id: 'USB' }]
  await hotplug.poll(service, 50)
  assert.equal(events.length, 0)
  await hotplug.poll(service, 100)
  assert.equal(events.length, 1)
  await hotplug.poll(service, 200)
  assert.equal(events.length, 1)
  cards = [{ card: 1, id: 'USB' }]
  await hotplug.poll(service, 300)
  assert.equal(events.length, 2)
})

test('scan failures and rescan errors stay values', async () => {
  const failing = create_hotplug({
    scan: async () => {
      throw new Error('sysfs missing')
    },
    interval_ms: 0,
  })
  assert.equal(await failing.poll({ rescan: async () => null }, 0), null)

  let cards = [{ card: 0, id: 'PCH' }]
  const changed = create_hotplug({ scan: () => cards, interval_ms: 0 })
  assert.equal(await changed.poll({ rescan: async () => null }, 0), null)
  cards = [{ card: 1, id: 'USB' }]
  const failure = await changed.poll({
    rescan: async () => {
      throw new Error('rescan failed')
    },
  }, 0)
  assert.ok(failure instanceof Error)
  assert.ok(failure.message.includes('rescan failed'))
})

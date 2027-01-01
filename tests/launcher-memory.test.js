// launcher memory — the resident loop keeps its heap and the face's arena flat
// across repeated open/type/close and catalog refresh cycles.

import { assert, test } from 'test:runner'
import { mkdir, readFile, remove } from 'rt:io'
import { create_typeface } from '../src/bar/typeface.js'
import { create_command } from '../src/launcher/command.js'
import { normalize_config } from '../src/launcher/config.js'
import { load_catalog_cached } from '../src/launcher/load.js'
import { valid_objects } from '../src/launcher/model.js'
import { create_painter, metrics_of } from '../src/launcher/paint.js'
import { run_warm } from '../src/launcher/warm.js'

const OBJECTS = 3000
const CYCLES = 24

const catalog_objects = () =>
  valid_objects(
    Array.from({ length: OBJECTS }, (_, at) => ({
      id: `app:app${at}`,
      type: 'application',
      label: `Application ${at}`,
      detail: `/opt/dominux/share/applications/app${at}.desktop ${'x'.repeat(80)}`,
      keywords: ['launcher', 'application', `keyword${at}`],
      source: 'desktop',
      payload: { exec: `/usr/bin/app${at}`, terminal: false },
    })),
  )

const key_message = (text) => ({ type: 'key', keyval: text.codePointAt(0), state: 0, text })

const fake_surface = (batches) => {
  const queue = batches.slice()
  let presents = 0
  return {
    get presents() {
      return presents
    },
    async present() {
      presents += 1
      return true
    },
    async pump() {
      return queue.shift() ?? []
    },
    async grab() {
      return true
    },
    async ungrab() {
      return true
    },
    async unmap() {
      return true
    },
    alive: () => true,
    async close() {
      return true
    },
  }
}

const fake_control = (verbs) => {
  const pending = verbs.slice()
  return { read: async () => pending.shift() ?? null, close: async () => true }
}

const run_cycle = async (command, surface, painter) =>
  run_warm({
    command,
    surface,
    painter,
    control: fake_control(['toggle', 'toggle', 'quit']),
    perform: async () => true,
    save: async () => true,
    sleep: async () => {},
    should_stop: () => false,
  })

const rss_kb = async () => {
  const text = await readFile('/proc/self/status', { encoding: 'utf8' })
  const match = /VmRSS:\s+(\d+)/.exec(text)
  return match === null ? 0 : Number(match[1])
}

test('repeated open/type/close and catalog refresh cycles stay bounded', async () => {
  const metrics = metrics_of(1000)
  const face = await create_typeface({ height: metrics.face })
  const small = await create_typeface({ height: metrics.small })
  assert.ok(face !== null && small !== null, 'the bundled face must load for the render path')
  const painter = create_painter({
    width: metrics.width,
    height: metrics.max_height,
    typeface: face,
    small,
    milli: 1000,
  })
  const objects = catalog_objects()
  const config = normalize_config({
    sources: { desktop: false, path: false, hosts: false, files: true, media: false, collections: false },
  })
  const scanners = { files: () => objects }
  const usage = { get: () => null, bump: () => 1 }
  const root = `/tmp/dominux-launcher-memory-${Date.now()}`
  const cachePath = `${root}/catalog.json`
  await mkdir(root)
  const batches = [[key_message('a'), key_message('p'), key_message('p')], [], [], []]
  let baseline = 0
  try {
    for (let cycle = 0; cycle < CYCLES; cycle += 1) {
      const catalog = await load_catalog_cached(config, {
        cachePath,
        scanners,
        force: cycle % 4 === 0,
      })
      const command = create_command({ objects: catalog.objects, actions: catalog.actions, usage })
      const surface = fake_surface(batches)
      const done = await run_cycle(command, surface, painter)
      assert.equal(done, true, 'the warm loop terminates on quit')
      assert.ok(surface.presents >= 2, 'the cycle paints the opened window')
      assert.ok(face.width('Application') > 0, 'the face survives cache rewrites')
      if (cycle === 4) baseline = await rss_kb()
    }
    const final = await rss_kb()
    assert.ok(final - baseline < 192 * 1024, `launcher cycle memory grew ${final - baseline} kB`)
  } finally {
    await remove(root, { recursive: true })
  }
})

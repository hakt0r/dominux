// bar-frames — the present cadence: 20 Hz default, sample-and-hold history,
// ring depth and the Present options the bar actually sends.

import { assert, test } from 'test:runner'
import { create_bar } from '../src/bar/index.js'
import { DEFAULT_CONFIG, frame_interval_ms, normalize_config, parse_config, sample_config } from '../src/bar/config.js'
import { ACTIVE_MS, pacing_ms } from '../src/bar/panel/support.js'
import { pack } from '../src/bar/paint.js'
import { DEFAULT_THEME, palette_of } from '../src/bar/theme.js'
import { BAR_PRESENT_OPTIONS, BAR_RING } from '../src/bar/present.js'
import { PRESENT_NAME, present_options, reusable, RING_DEFAULT } from '../src/x11p/presenter.js'

const ASYNC = 1
const COPY = 2

const counting_surface = () => {
  let calls = 0
  const rendered = []
  return {
    backend: 'test',
    get calls() {
      return calls
    },
    get rendered() {
      return rendered
    },
    render: (model) => {
      calls += 1
      rendered.push(model)
      return true
    },
  }
}

const constant_bar = (surface, overrides = {}) =>
  create_bar({
    width: 320,
    height: 24,
    surface,
    clock: () => Date.UTC(2026, 0, 1),
    sensors: { read: async () => ({ user: 'a', host: 'b', cpu: 0.2, memory: 0.3, net: 0.1 }) },
    ...overrides,
  })

// Xorg matches extension names case-sensitively; `PRESENT` silently disabled
// presentation on every real X server.
await test('the presenter asks for the canonical Present extension name', () => {
  assert.equal(PRESENT_NAME, 'Present')
})

await test('the default caps the bar at 20 Hz while fps 0 follows the panel', () => {
  assert.equal(normalize_config({}).fps, 20)
  assert.equal(normalize_config({ fps: 0 }).fps, 0)
  assert.equal(normalize_config({ fps: 20 }).fps, 20)
  assert.equal(normalize_config({ fps: 144 }).fps, 144)
  assert.equal(normalize_config({ fps: 999 }).fps, 240)
  assert.equal(frame_interval_ms(0), 0, 'the panel rate is paced by Present completion')
  assert.ok(Math.abs(frame_interval_ms(120) - 8.333) < 0.01, 'an explicit fps keeps its interval')
  assert.ok(Math.abs(frame_interval_ms(20) - 50) < 0.01, 'the default frame interval is 50 ms')
})

await test('legacy configs migrate fps 0 to the 20 Hz default', () => {
  assert.equal(DEFAULT_CONFIG.fps, 20)
  const legacy = parse_config(JSON.stringify({ height: 24, fps: 0 }))
  assert.equal(legacy.fps, 20, 'an old config without a version maps panel-rate 0 to the new default')
  assert.equal(normalize_config(legacy).fps, 20)
  assert.equal(parse_config(JSON.stringify({ height: 24, fps: 30 })).fps, 30, 'an explicit fps is preserved')
  assert.equal(parse_config(JSON.stringify({ version: 2, fps: 0 })).fps, 0, 'version 2 keeps explicit panel-rate')
  assert.equal(normalize_config(parse_config(JSON.stringify({ version: 2, fps: 0 }))).fps, 0)
  assert.equal(normalize_config(legacy, { fps: 0 }).fps, 0, 'the CLI still requests panel-rate explicitly')
  const sample = JSON.parse(sample_config())
  assert.equal(sample.fps, 20)
  assert.equal(sample.version, 2)
})

await test('every frame presents the last sampled datapoint', async () => {
  const surface = counting_surface()
  const bar = await constant_bar(surface)
  await bar.update()
  assert.equal(await bar.frame(0), true, 'the first frame is drawn')
  assert.equal(await bar.frame(0.01), true, 'sample-and-hold draws between samples')
  assert.equal(await bar.frame(0.05), true, 'and after a new sample')
  assert.equal(surface.calls, 3, 'one compute pass per frame')
})

await test('the history field advances across frames with constant sensors', async () => {
  const surface = counting_surface()
  const bar = await constant_bar(surface)
  await bar.update()
  assert.equal(bar.model.history.head, 0)
  assert.equal(await bar.frame(1), true)
  assert.equal(bar.model.history.head, 1, 'the first frame samples the series')
  assert.equal(bar.model.history.active, 3, 'cpu, memory and net rows are live')
  assert.ok(Math.abs(bar.model.history.value(0, 1) - 0.2) < 1e-6)
  assert.ok(Math.abs(bar.model.history.value(1, 1) - 0.3) < 1e-6)
  assert.ok(Math.abs(bar.model.history.value(2, 1) - 0.1) < 1e-6)
  assert.equal(await bar.frame(1.04), true)
  assert.equal(bar.model.history.head, 2, 'a later frame scrolls the ring')
  assert.equal(await bar.frame(1.08), true)
  assert.equal(bar.model.history.head, 3)
  assert.equal(await bar.frame(1.09), true, 'between samples the last datapoint is held')
  assert.equal(bar.model.history.head, 3, 'inside 1/30 s the ring is not pushed again')
  assert.equal(surface.calls, 4)
})

await test('the default 20 Hz cadence still pushes one column per frame', async () => {
  const surface = counting_surface()
  const bar = await constant_bar(surface)
  await bar.update()
  for (let frame = 0; frame < 10; frame++) assert.equal(await bar.frame(1 + frame * 0.05), true)
  assert.equal(bar.model.history.head, 10, 'every 50 ms frame advances the graph by one column')
  assert.equal(surface.calls, 10, 'every frame presents')
})

await test('a sensor update lands in the next history sample', async () => {
  const surface = counting_surface()
  let cpu = 0.2
  const bar = await constant_bar(surface, {
    sensors: { read: async () => ({ user: 'a', host: 'b', cpu, memory: 0.3, net: 0.1 }) },
  })
  await bar.update()
  await bar.frame(1)
  cpu = 0.8
  await bar.update()
  assert.equal(await bar.frame(1.04), true)
  const history = bar.model.history
  assert.equal(history.head, 2)
  assert.ok(Math.abs(history.value(0, 2) - 0.8) < 1e-6, 'the new CPU sample fills the head column')
  assert.ok(Math.abs(history.value(0, 1) - 0.2) < 1e-6, 'older columns keep their samples')
})

await test('a repeated status update still redraws the field', async () => {
  const surface = counting_surface()
  const bar = await constant_bar(surface)
  await bar.update()
  await bar.frame(0)
  bar.set_status({ title: 'xterm' })
  await bar.frame(0.05)
  bar.set_status({ title: 'xterm' })
  assert.equal(await bar.frame(0.06), true)
  assert.equal(surface.calls, 3)
})

await test('gauge easing keeps rendering and settles on the target', async () => {
  const surface = counting_surface()
  let cpu = 0.2
  const bar = await constant_bar(surface, {
    sensors: { read: async () => ({ user: 'a', host: 'b', cpu, memory: 0.3, net: 0.1 }) },
  })
  await bar.update()
  assert.equal(await bar.frame(1), true)
  assert.equal(surface.rendered[0].gauges[0].value, 0.2, 'the first frame shows the sampled gauge')
  cpu = 0.8
  await bar.update()
  for (const time of [1.02, 1.1, 1.3, 1.5]) assert.equal(await bar.frame(time), true)
  const values = surface.rendered.slice(1).map((frame) => frame.gauges[0].value)
  assert.ok(values[0] > 0.2 && values[0] < 0.8, 'the gauge eases toward the new value')
  assert.ok(values[1] > values[0] && values[2] > values[1], 'successive frames keep easing')
  assert.equal(values.at(-1), 0.8, 'within the settle threshold the gauge snaps to target')
  assert.equal(await bar.frame(1.6), true, 'settled frames still present')
  assert.equal(surface.rendered.at(-1).gauges[0].value, 0.8)
  assert.equal(surface.calls, 6)
})

await test('a marquee scrolls the title and then restores it', async () => {
  const surface = counting_surface()
  const bar = await constant_bar(surface, { width: 960, clock: () => 1000, title: 'xterm' })
  await bar.update()
  bar.set_notify({ count: 0, unread: 0, seq: 1, latest: { id: 1, app: 'mail', summary: 'hello' } })
  assert.equal(await bar.frame(1), true)
  const palette = palette_of(DEFAULT_THEME)
  assert.ok(
    surface.rendered.at(-1).draws.glyphs.some((glyph) => glyph.color === pack(palette.neon)),
    'the marquee paints at full neon when it starts',
  )
  assert.equal(await bar.frame(60), true)
  assert.ok(
    surface.rendered.at(-1).draws.glyphs.some((glyph) => glyph.color === pack(palette.dim)),
    'after it runs off, the title is drawn again',
  )
})

await test('the active loop polls faster than the 30 Hz history sample', () => {
  assert.ok(ACTIVE_MS > 0)
  assert.ok(ACTIVE_MS < 1000 / 30, 'the loop must outpace the history sample interval')
  assert.equal(pacing_ms(false, 0, 0), ACTIVE_MS)
  assert.equal(pacing_ms(true, 100 / 3, 10), 24, 'an fps cap waits the remaining interval')
  assert.equal(pacing_ms(false, 50, 0), 50, 'a capped frame sleeps the whole interval in one wake')
  assert.equal(pacing_ms(false, 50, 20), 30, 'work inside the interval shortens the sleep')
})



await test('the bar ring is deeper than the popup ring', () => {
  assert.equal(RING_DEFAULT, 2, 'the popup keeps its two-slot ring')
  assert.equal(BAR_RING, 4, 'the bar buffers four frames')
})

await test('a slot is reusable only after its idle fence signals', () => {
  assert.equal(reusable({ presented: false }, 0n), true, 'a slot never presented is free')
  assert.equal(reusable({ presented: true }, 0n), false, 'a presented slot waits for the fence')
  assert.equal(reusable({ presented: true }, 1n), true, 'the signalled fence frees the slot')
  assert.equal(reusable({ presented: true }, null), true, 'a missing fence degrades to free')
})

await test('the bar presents Async without Copy', () => {
  assert.equal(BAR_PRESENT_OPTIONS, ASYNC)
  assert.equal(BAR_PRESENT_OPTIONS & COPY, 0, 'the bar never asks the server to copy')
  assert.equal(present_options(false), ASYNC)
  assert.equal(present_options(true), ASYNC | COPY, 'the popup can still request a copy')
})

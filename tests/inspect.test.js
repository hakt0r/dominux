// inspect — series, snapshots, server/bar counters, readable summary and HUD scene.

import { assert, test } from 'test:runner'
import { mkdir, remove } from 'rt:io'
import { create_series } from '../src/inspect/series.js'
import { read_snapshots, write_snapshot } from '../src/inspect/snapshot.js'
import { create_server_metrics } from '../src/inspect/server-metrics.js'
import { create_bar_metrics } from '../src/inspect/bar-metrics.js'
import { head_of, summarize } from '../src/inspect/summary.js'
import { hud_model, render_hud } from '../src/inspect/hud.js'
import { inspect_base } from '../src/inspect/paths.js'
import { format_inspect } from '../tools/cli/inspect.js'
import { palette_of } from '../src/bar/theme.js'

const the_error = (error) => error
const temp_dir = async (label) => {
  const dir = `/tmp/dominux-inspect-${label}-${Date.now()}-${Math.floor(Math.random() * 1000)}`
  await mkdir(dir)
  return dir
}
const fake_face = (height = 12) => ({
  line_height: height,
  ascent: height,
  width: (text) => String(text).length * 7,
  draw: (frame, width, h, text, x, y, color, limit) => {
    for (let row = y; row < Math.min(h, y + height); row++) {
      for (let column = x; column < Math.min(width, x + String(text).length * 7, limit); column++) {
        const at = (row * width + column) * 4
        frame[at] = color[2]
        frame[at + 1] = color[1]
        frame[at + 2] = color[0]
        frame[at + 3] = 255
      }
    }
    return String(text).length * 7
  },
})

await test('series reports rolling average, quantiles and last value', () => {
  const series = create_series(4)
  for (const value of [10, 20, 30, 40, 50]) series.push(value)
  const stats = series.stats()
  assert.equal(series.length, 4)
  assert.equal(stats.last, 50)
  assert.equal(stats.max, 50)
  assert.equal(stats.min, 20)
  assert.equal(stats.avg, 35)
  assert.equal(stats.p95, 50)
  assert.deepEqual(series.list(), [20, 30, 40, 50])
})

await test('snapshots round-trip through the inspect directory and ignore malformed files', async () => {
  const dir = await temp_dir('snapshots')
  try {
    await write_snapshot(dir, 'inspect-server.json', { kind: 'server', pid: 1 })
    await write_snapshot(dir, 'inspect-bar-7.json', { kind: 'bar', pid: 7 })
    const records = await read_snapshots(dir)
    assert.equal(records.length, 2)
    assert.ok(records.some((record) => record.kind === 'server'))
    assert.ok(records.some((record) => record.kind === 'bar' && record.pid === 7))
  } finally {
    await remove(dir, { recursive: true }).catch(the_error)
  }
})

await test('inspect_base uses a tmpfs path per display and honours the override', () => {
  assert.equal(inspect_base((key) => key === 'DISPLAY' ? ':7' : null), '/dev/shm/dominux-inspect-7')
  assert.equal(inspect_base(() => null, 3), '/dev/shm/dominux-inspect-3')
  assert.equal(inspect_base(() => null), '/dev/shm/dominux-inspect-0')
  assert.equal(
    inspect_base((key) => key === 'DOMINUX_INSPECT_DIR' ? '/tmp/inspect-here' : null),
    '/tmp/inspect-here',
  )
})

await test('server metrics track tick phases, compose cost and scanout intervals', async () => {
  let at = 1000
  const written = []
  const metrics = create_server_metrics({
    base: '/tmp/unused',
    pid: 42,
    display: 1,
    version: '0.12.9',
    phaseNames: ['poll.wait', 'display.present'],
    intervalMs: 1000,
    now: () => at,
    write: async (base, name, record) => {
      written.push({ base, name, record })
      return true
    },
  })
  metrics.tick({ at: 1000, work: 2, waited: 14, phases: [14, 1], clients: 3, slow: false })
  metrics.compose({ at: 1010, ms: 1.5, rects: 2, heads: 3 })
  metrics.flip('DP-2', { at: 1000, periodMs: 16.667, primary: true, width: 1920, height: 1080, waitMs: 8 })
  metrics.flip('DP-2', { at: 1016.667, periodMs: 16.667, primary: true, width: 1920, height: 1080, waitMs: 8 })
  metrics.flip('DP-2', { at: 1050, periodMs: 16.667, primary: true, width: 1920, height: 1080, waitMs: 30 })
  at = 2000
  await metrics.flush(at)
  assert.equal(written.length, 1)
  const snapshot = written[0].record
  assert.equal(snapshot.kind, 'server')
  assert.equal(snapshot.pid, 42)
  assert.equal(snapshot.tick.clients, 3)
  assert.equal(snapshot.compose.frames, 1)
  assert.equal(snapshot.compose.avgMs, 1.5)
  assert.equal(snapshot.phases['display.present'].avgMs, 1)
  const head = snapshot.heads.find((entry) => entry.name === 'DP-2')
  assert.equal(head.primary, true)
  assert.equal(head.width, 1920)
  assert.equal(head.dropped, 1)
  assert.equal(head.idle, 0)
  assert.equal(snapshot.idle, 0)
  assert.ok(head.fps > 0)
})

await test('head dropped counts missed flips and keeps idle vblanks separate', () => {
  const metrics = create_server_metrics({
    base: '/tmp/unused',
    pid: 2,
    display: 1,
    intervalMs: 1000,
    now: () => 1300,
    write: async () => true,
  })
  const flip = (time, waitMs) =>
    metrics.flip('DP-2', { at: time, periodMs: 16.667, primary: true, width: 1920, height: 1080, waitMs })
  flip(1000, 8)
  flip(1016.667, 8)
  flip(1100, 8)
  flip(1150, 32)
  flip(1200, undefined)
  const snapshot = metrics.snapshot(1300)
  const head = snapshot.heads.find((entry) => entry.name === 'DP-2')
  assert.equal(head.dropped, 1, 'only the in-flight flip that missed a vblank counts')
  assert.equal(head.idle, 7, 'idle gaps are not dropped frames')
  assert.equal(snapshot.dropped, 1)
  assert.equal(snapshot.idle, 7)
})

await test('bar metrics count frames, render and present time and keep tray marks', async () => {
  let at = 1000
  const written = []
  const metrics = create_bar_metrics({
    base: '/tmp/unused',
    pid: 9,
    output: 'DP-2',
    primary: true,
    backend: 'wgpu',
    width: 1920,
    height: 24,
    configuredFps: 20,
    intervalMs: 1000,
    now: () => at,
    write: async (base, name, record) => {
      written.push(record)
      return true
    },
  })
  metrics.frame({ at: 1000, drew: true, renderMs: 1.2, presentMs: 0.4 })
  metrics.frame({ at: 1050, drew: true, renderMs: 0.8, presentMs: 0.3 })
  metrics.frame({ at: 1060, drew: false, renderMs: 0, presentMs: 0 })
  at = 2000
  await metrics.flush(at)
  const record = written[written.length - 1]
  assert.equal(record.kind, 'bar')
  assert.equal(record.output, 'DP-2')
  assert.equal(record.frame.count, 2)
  assert.ok(record.frame.fps > 0)
  assert.equal(record.frame.renderMs, 1)
  assert.equal(record.frame.skipped, 1)
  assert.ok(Array.isArray(record.tray.marks))
})

await test('summary picks the primary live head and the inspect formatter prints it', () => {
  const at = 5000
  const server = {
    schema: 1,
    kind: 'server',
    pid: 12,
    display: 1,
    version: '0.12.9',
    updatedAt: 4900,
    tick: { fps: 60, workMs: 1.2, pollMs: 14.8, clients: 4, presents: 1, slow: 0 },
    compose: { avgMs: 0.5, maxMs: 2, avgRects: 1, heads: 3, frames: 10, fps: 59 },
    phases: { 'display.present': { avgMs: 0.6, maxMs: 2 } },
    heads: [
      { name: 'HDMI-A-1', primary: false, live: true, fps: 59, intervalMs: 16.7, p95Ms: 17, dropped: 0 },
      { name: 'DP-2', primary: true, live: true, fps: 60, intervalMs: 16.6, p95Ms: 16.8, dropped: 1, width: 1920, height: 1080 },
    ],
  }
  const bars = [{ schema: 1, kind: 'bar', pid: 13, output: 'DP-2', primary: true, backend: 'wgpu', width: 1920, height: 24, configuredFps: 20, updatedAt: 4950, frame: { fps: 20, renderMs: 0.4, presentMs: 0.2, loopMs: 49 }, tray: { marks: [] } }]
  const records = [server, bars[0]]
  const summary = summarize(records, at)
  assert.equal(head_of(server).name, 'DP-2')
  assert.equal(summary.bars.length, 1)
  const formatted = format_inspect(records, { at })
  assert.ok(formatted.text.includes('server 0.12.9'))
  assert.ok(formatted.text.includes('head   DP-2 1920x1080'))
  assert.ok(formatted.text.includes('bars   1 live'))
  const model = hud_model({ summary: { ...summary, palette: palette_of({}) }, at })
  assert.equal(model.fps, 60)
  const scene = render_hud({
    palette: palette_of({}),
    faces: { small: fake_face(10), large: fake_face(20) },
    summary: { ...summary, palette: palette_of({}) },
    at,
  })
  assert.equal(scene.pixels.length, scene.width * scene.height * 4)
  assert.ok(scene.key.includes('60.0 FPS'))
})

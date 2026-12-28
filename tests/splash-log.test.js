// splash-log — the boot log panel is the display list: sequence gutter, unit
// tones, a highlighted newest line and a label that names the current unit.

import { assert, test } from 'test:runner'
import { create_splash, EMPTY_LOG, log_tail, splash_layout, splash_runs } from '../src/server/splash.js'
import { palette_of } from '../src/bar/theme.js'
import { text_width } from '../src/bar/bitmap.js'

const LINES = [
  '[    0.000000] Linux version 6.1.0-dominux',
  '[    0.412345] Memory: 8123M available',
  'Starting Network Manager...',
  'Started sshd.service',
  'Reached target Multi-User System',
  'Failed cups.service',
  'Starting NetworkManager.service...',
]

const CURRENT = 'Starting NetworkManager.service...'
const VIEW = { width: 1920, height: 1080, scale: 2 }
const FULL = Array.from({ length: 24 }, (_, index) => (index === 23 ? CURRENT : `boot line ${index + 1}`))
const NARROW = { width: 956, height: 1011, scale: 1 }
const NARROW_LINES = Array.from(
  { length: 26 },
  (_, index) => (index === 25 ? CURRENT : `[    0.000000] console row ${index + 1}`),
)

const content = (overrides = {}) => ({
  lines: LINES,
  seq: LINES.length,
  progress: 0.4,
  label: CURRENT,
  current: CURRENT,
  state: 'starting',
  mode: 'journal',
  elapsed: 37,
  uptime: 3 * 86400 + 4 * 3600 + 12 * 60,
  host: 'host3',
  kernel: '6.12.9-dominux',
  message: null,
  masked: '',
  ...overrides,
})

const line_runs = (runs) => runs.filter((run) => /^log:\d+$/.test(run.id))
const gutter_runs = (runs) => runs.filter((run) => run.id.endsWith(':gutter'))
const run_width = (run) =>
  run.segments === undefined ? text_width(run.text, Math.max(1, Math.round(run.size / 8))) : run.segments.reduce(
    (total, segment) => total + text_width(segment.text, Math.max(1, Math.round(run.size / 8))),
    0,
  )
const run_box = (run) => {
  const width = run_width(run)
  const left = run.right !== undefined ? run.right - width : run.center !== undefined ? run.center - width / 2 : run.x
  return { left, right: Math.min(left + width, run.limit ?? Infinity), top: run.y, bottom: run.y + run.size }
}

const fake_boot = (initial) => {
  let snapshot = initial
  let dismissed = false
  return {
    get dismissed() {
      return dismissed
    },
    update() {
      return snapshot
    },
    snapshot() {
      return snapshot
    },
    set(next) {
      snapshot = next
    },
    dismiss() {
      dismissed = true
      return true
    },
  }
}

const test_splash = (boot) =>
  create_splash({
    assets: {
      width: 640,
      height: 400,
      scale: 1,
      palette: palette_of({}),
      text: { title: 'dominux', tagline: 'X11  ·  DRM  ·  VULKAN' },
      display: null,
      body: null,
      log: null,
      boot,
    },
  })

await test('the log panel is the centrepiece and carries the tail', () => {
  const { layout, runs } = splash_runs({ ...VIEW, content: content({ lines: FULL, seq: FULL.length }) })
  const shown = line_runs(runs)
  assert.deepEqual(shown.map((run) => run.line), FULL)
  assert.ok(layout.logPanel.height >= layout.height * 0.55, 'the boot log covers at least 55% of the screen')
  assert.ok(layout.log.lines >= 22 && layout.log.lines <= 28, '22-28 rows are visible at 1080p/2x')
  assert.equal(shown.at(-1).line, CURRENT, 'the newest line is last')
  assert.ok(layout.log.y >= layout.logPanel.y)
  assert.ok(layout.log.bottom <= layout.logPanel.y + layout.logPanel.height)
  assert.equal(gutter_runs(runs).at(-1).text, String(FULL.length).padStart(3, '0'))
})

await test('only the tail of a long boot fits the panel', () => {
  const many = Array.from({ length: 60 }, (_, index) => `line ${index}`)
  const { layout, runs } = splash_runs({ ...VIEW, content: content({ lines: many }) })
  const shown = line_runs(runs)
  assert.equal(shown.length, layout.log.lines)
  assert.equal(shown.at(-1).line, 'line 59')
  assert.equal(log_tail(many, 3).at(-1), 'line 59')
})

await test('service lines carry their tone, the unit name is accent and kernel lines stay dim', () => {
  const { runs } = splash_runs({ ...VIEW, content: content() })
  const run = (line) => line_runs(runs).find((entry) => entry.line === line)
  assert.equal(run('Started sshd.service').tone, 'good')
  assert.equal(run('Starting Network Manager...').tone, 'warn')
  assert.equal(run('Failed cups.service').tone, 'bad')
  assert.equal(run('[    0.000000] Linux version 6.1.0-dominux').tone, 'dim')
  assert.equal(run('Reached target Multi-User System').tone, 'text')
  const segment = (line, text) => run(line).segments.find((entry) => entry.text === text)
  assert.equal(segment('Started sshd.service', 'sshd.service').tone, 'accent')
  assert.equal(segment('Started sshd.service', 'Started ').tone, 'good')
  assert.equal(segment('Failed cups.service', 'cups.service').tone, 'accent')
})

await test('the current unit is the progress label and the newest log line', () => {
  const { runs } = splash_runs({ ...VIEW, content: content() })
  const label = runs.find((run) => run.id === 'label')
  assert.equal(label.text, CURRENT)
  assert.ok(line_runs(runs).some((run) => run.line === CURRENT))
  const elapsed = runs.find((run) => run.id === 'elapsed')
  assert.equal(elapsed.segments[0].text, 'T+00:37')
  assert.equal(elapsed.segments.at(-1).text, '  40%')
})

await test('no text yet renders a waiting line, not an empty panel', () => {
  const { runs } = splash_runs({ ...VIEW, content: content({ lines: [], seq: 0, current: '', label: '' }) })
  const empty = runs.find((run) => run.id === 'log:empty')
  assert.equal(empty.text, EMPTY_LOG)
  assert.equal(empty.tone, 'dim')
  assert.equal(runs.find((run) => run.id === 'label').text, EMPTY_LOG)
  assert.deepEqual(line_runs(runs), [])
})

await test('the prompt runs keep the masked input and the progress label', () => {
  const { runs } = splash_runs({
    ...VIEW,
    content: content({ message: 'Disk password:', masked: '***' }),
  })
  const ids = runs.map((run) => run.id)
  assert.ok(ids.includes('prompt'))
  assert.ok(ids.includes('masked'))
  assert.ok(ids.includes('hint'))
  assert.ok(ids.includes('label'))
  assert.equal(runs.find((run) => run.id === 'masked').text, '***')
})

await test('a new line bumps the frame version even at the same progress', () => {
  const boot = fake_boot({ ...content(), seq: 1, lines: ['Started a.service'] })
  const splash = test_splash(boot)
  const first = splash.frame(0)
  boot.set({ ...content(), seq: 1, lines: ['Started a.service'] })
  assert.equal(splash.frame(500), first, 'an unchanged model is cached')
  boot.set({ ...content(), seq: 2, lines: ['Started a.service', 'Started b.service'] })
  const next = splash.frame(1000)
  assert.notEqual(next.version, first.version)
  assert.ok(next.version.startsWith('2|'))
})

await test('the masthead carries host, kernel, uptime, mode and state, right aligned', () => {
  const { layout, runs } = splash_runs({ ...VIEW, content: content() })
  const system = runs.filter((run) => run.id.startsWith('system:'))
  assert.equal(system.length, 5)
  assert.ok(system.every((run) => run.right === layout.panel.x + layout.panel.width))
  const text = system.map((run) => run.segments.map((segment) => segment.text).join(''))
  assert.ok(text.some((row) => row.includes('host3')))
  assert.ok(text.some((row) => row.includes('6.12.9-dominux')))
  assert.ok(text.some((row) => row.includes('3d 04:12')))
  assert.ok(text.some((row) => row.includes('1920×1080 @ 2x')))
  const footer = runs.find((run) => run.id === 'footer')
  assert.ok(footer.text.includes('dominux'))
  assert.ok(footer.text.includes('1920×1080 @ 2x'))
})

await test('the layout keeps the progress bar below the log panel', () => {
  const layout = splash_layout(VIEW)
  assert.ok(layout.bar.y > layout.logPanel.y + layout.logPanel.height)
  assert.ok(layout.bar.y + layout.bar.height < layout.height)
  assert.ok(Math.abs(layout.panel.x * 2 + layout.panel.width - VIEW.width) <= 1)
  assert.ok(Math.abs(layout.panel.y * 2 + layout.panel.height - VIEW.height) <= 1)
  assert.ok(layout.log.right > layout.log.textX)
  assert.ok(layout.prompt.width < layout.logPanel.width)
})

await test('narrow widths stack the system block and still keep every run inside the panel', () => {
  const { layout, runs } = splash_runs({
    width: 420,
    height: 700,
    scale: 1,
    content: content({ lines: [], seq: 0, current: '', label: '' }),
  })
  assert.equal(layout.system.stacked, true, 'the system block moves under the tagline')
  assert.ok(layout.system.y > layout.tagline.y)
  const system = runs.filter((run) => run.id.startsWith('system:'))
  assert.ok(system.every((run) => run.x === layout.panel.x))
  for (const run of runs) {
    const box = run_box(run)
    assert.ok(box.left >= layout.panel.x, `run ${run.id} starts inside the panel`)
    assert.ok(box.right <= layout.panel.x + layout.panel.width, `run ${run.id} ends inside the panel`)
    assert.ok(box.top >= layout.panel.y, `run ${run.id} starts below the panel top`)
    assert.ok(box.bottom <= layout.panel.y + layout.panel.height, `run ${run.id} ends inside the panel`)
  }
})

await test('the 956x1011 console layout keeps every run inside the panel', () => {
  const { layout, runs } = splash_runs({
    ...NARROW,
    content: content({ lines: NARROW_LINES, seq: NARROW_LINES.length, mode: 'console', state: 'console' }),
  })
  const titleWidth = text_width('dominux', Math.max(1, Math.round(layout.titleSize / 8)))
  assert.ok(layout.title.x >= layout.panel.x, 'the wordmark starts inside the panel')
  assert.ok(layout.title.limit <= layout.panel.x + layout.panel.width, 'the wordmark limit stays inside the panel')
  assert.ok(layout.title.x + titleWidth <= layout.title.limit, 'the measured wordmark fits its column')
  assert.equal(layout.log.lines, NARROW_LINES.length, 'all 26 console rows are visible')
  assert.ok(
    layout.logPanel.height <= layout.log.lines * layout.log.lineHeight + layout.log.chrome + 1,
    'the panel is sized to the rows it uses, with no empty tail',
  )
  for (const run of runs) {
    const box = run_box(run)
    assert.ok(box.left >= layout.panel.x, `run ${run.id} starts at or right of the panel: ${box.left}`)
    assert.ok(box.right <= layout.panel.x + layout.panel.width, `run ${run.id} ends inside the panel: ${box.right}`)
    assert.ok(box.top >= layout.panel.y, `run ${run.id} starts at or below the panel top: ${box.top}`)
    assert.ok(box.bottom <= layout.panel.y + layout.panel.height, `run ${run.id} ends inside the panel: ${box.bottom}`)
  }
})

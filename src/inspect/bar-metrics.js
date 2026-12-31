import { create_series } from './series.js'
import { create_writer, remove_snapshot, write_snapshot } from './snapshot.js'
import { inspect_base, inspect_name } from './paths.js'
import { recent_marks } from '../tray/timing.js'

const DEFAULT_INTERVAL_MS = 1000
const round = (value, digits = 2) => {
  if (!Number.isFinite(value)) return 0
  const scale = 10 ** digits
  return Math.round(value * scale) / scale
}

export const create_bar_metrics = (
  {
    base = inspect_base(),
    pid = 0,
    output = '',
    primary = false,
    backend = '',
    width = 0,
    height = 0,
    configuredFps = 0,
    intervalMs = DEFAULT_INTERVAL_MS,
    now = Date.now,
    write = write_snapshot,
  } = {},
) => {
  const name = inspect_name('bar', pid)
  const startedAt = now()
  const intervals = create_series(120)
  const renders = create_series(120)
  const presents = create_series(120)
  const loops = create_series(120)
  let windowStart = startedAt
  let frames = 0
  let windowFrames = 0
  let lastFrameAt = 0
  let lastLoopAt = 0
  let skipped = 0

  const build = (at = now()) => {
    const elapsed = Math.max(1, at - windowStart)
    const interval = intervals.stats()
    const render = renders.stats()
    const present = presents.stats()
    const loop = loops.stats()
    return {
      schema: 1,
      kind: 'bar',
      pid,
      output,
      primary,
      backend,
      width,
      height,
      configuredFps,
      startedAt,
      updatedAt: at,
      frame: {
        count: frames,
        fps: round((windowFrames * 1000) / elapsed, 1),
        intervalMs: round(interval.avg),
        p95Ms: round(interval.p95),
        maxMs: round(interval.max),
        renderMs: round(render.avg),
        renderMaxMs: round(render.max),
        presentMs: round(present.avg),
        presentMaxMs: round(present.max),
        loopMs: round(loop.avg),
        skipped,
      },
      tray: { marks: recent_marks(24) },
    }
  }

  const capture = (at = now()) => {
    const record = build(at)
    windowStart = at
    windowFrames = 0
    return record
  }

  const writer = create_writer({
    base,
    name,
    intervalMs,
    now,
    write,
    build: capture,
    remove_file: remove_snapshot,
  })

  return {
    build,
    frame(sample = {}) {
      const at = Number.isFinite(sample.at) ? sample.at : now()
      if (sample.drew === false) {
        skipped += 1
        if (lastLoopAt > 0) loops.push(at - lastLoopAt)
        lastLoopAt = at
        const pending = writer.maybe(at)
        if (pending !== null && typeof pending.catch === 'function') pending.catch(() => false)
        return null
      }
      frames += 1
      windowFrames += 1
      if (lastFrameAt > 0) intervals.push(at - lastFrameAt)
      lastFrameAt = at
      if (lastLoopAt > 0) loops.push(at - lastLoopAt)
      lastLoopAt = at
      renders.push(sample.renderMs ?? 0)
      presents.push(sample.presentMs ?? 0)
      const pending = writer.maybe(at)
      if (pending !== null && typeof pending.catch === 'function') pending.catch(() => false)
      return null
    },
    snapshot(at = now()) {
      return build(at)
    },
    flush(at = now()) {
      return writer.flush(at)
    },
    close() {
      return writer.close()
    },
  }
}

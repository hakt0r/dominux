import { classify } from '../../backend/journal.js'
import { VERSION } from '../../version.js'
import { clamp01 } from '../numeric.js'
import {
  DEFAULT_WORDMARK,
  EMPTY_LOG,
  format_elapsed,
  format_scale,
  HINT,
  log_tail,
  LOG_TITLE,
  splash_layout,
} from './layout.js'
const TONES = Object.freeze({ started: 'good', starting: 'warn', failed: 'bad', kernel: 'dim', plain: 'text' })
const UNIT_PREFIX = /^(Started|Starting|Stopped|Stopping|Failed|Reloading|Restarting|Reached target)\s+(.+)$/
const TRAILING = /(\.{1,3})$/
const split_unit = (line) => {
  const match = UNIT_PREFIX.exec(line)
  if (match === null) return null
  const rest = match[2], trailing = TRAILING.exec(rest), suffix = trailing === null ? '' : trailing[1]
  const unit = suffix === '' ? rest : rest.slice(0, -suffix.length)
  return unit === '' ? null : { prefix: `${match[1]} `, unit, suffix }
}
const title_runs = (layout, text) => {
  const limit = layout.panel.x + layout.panel.width
  return [
    {
      id: 'title',
      face: 'display',
      tone: 'text',
      text: text.title,
      x: layout.title.x,
      y: layout.title.y,
      size: layout.titleSize,
      limit: layout.title.limit,
    },
    {
      id: 'tagline',
      face: 'body',
      tone: 'dim',
      text: text.tagline,
      x: layout.tagline.x,
      y: layout.tagline.y,
      size: layout.bodySize,
      limit,
    },
  ]
}
const system_runs = (layout) =>
  layout.system.rows.map((row, index) => ({
    id: `system:${index}`,
    face: 'body',
    tone: 'text',
    text: '',
    segments: row,
    ...(layout.system.stacked ? { x: layout.panel.x } : { right: layout.system.right }),
    y: layout.system.y + index * layout.system.lineHeight,
    size: layout.bodySize,
    limit: layout.system.right,
  }))
const panel_runs = (layout, content) => [
  {
    id: 'log-title',
    face: 'body',
    tone: 'accent',
    text: LOG_TITLE,
    x: layout.logTitle.x,
    y: layout.logTitle.y,
    size: layout.bodySize,
    limit: layout.log.right,
  },
  {
    id: 'log-mode',
    face: 'body',
    tone: 'text',
    text: String(content.mode || 'boot').toUpperCase(),
    right: layout.log.right,
    y: layout.logTitle.y,
    size: layout.bodySize,
    limit: layout.log.right,
  },
]
const line_runs = (layout, line, index, top) => {
  const tone = TONES[classify(line)] ?? 'text'
  const parts = split_unit(line),
    segments = parts === null
      ? [{ text: line, tone }]
      : [{ text: parts.prefix, tone }, { text: parts.unit, tone: 'accent' }, { text: parts.suffix, tone }].filter((
        segment,
      ) => segment.text !== '')
  return {
    id: `log:${index}`,
    line,
    face: 'log',
    tone,
    text: line,
    segments,
    x: layout.log.textX,
    y: top,
    size: layout.logSize,
    limit: layout.log.right,
  }
}
const log_runs = (layout, lines) => {
  const tail = log_tail(lines, layout.log.lines)
  if (tail.length === 0) {
    return [{
      id: 'log:empty',
      face: 'log',
      tone: 'dim',
      text: EMPTY_LOG,
      x: layout.log.x,
      y: layout.log.y + Math.round((layout.log.bottom - layout.log.y - layout.logSize) / 2),
      size: layout.logSize,
      limit: layout.log.right,
    }]
  }
  return tail.flatMap((line, index) => {
    const top = layout.log.y + index * layout.log.lineHeight +
      Math.max(0, Math.round((layout.log.lineHeight - layout.logSize) / 2))
    return [
      {
        id: `log:${index}:gutter`,
        face: 'log',
        tone: 'dim',
        text: String(index + 1).padStart(3, '0'),
        x: layout.log.x + layout.log.pointer,
        y: top,
        size: layout.logSize,
        limit: layout.log.right,
      },
      line_runs(layout, line, index, top),
    ]
  })
}
const progress_runs = (layout, content) => {
  const label = String(content.current || content.label || EMPTY_LOG)
  const percent = Math.round(clamp01(content.progress) * 100)
  return [
    {
      id: 'label',
      face: 'body',
      tone: TONES[classify(label)] ?? 'text',
      text: label,
      x: layout.label.x,
      y: layout.label.y,
      size: layout.bodySize,
      limit: layout.label.right - layout.ui(150),
    },
    {
      id: 'elapsed',
      face: 'body',
      tone: 'dim',
      text: '',
      segments: [{ text: `T+${format_elapsed(content.elapsed)}`, tone: 'dim' }, {
        text: `  ${percent}%`,
        tone: 'accent',
      }],
      right: layout.elapsed.right,
      y: layout.elapsed.y,
      size: layout.bodySize,
      limit: layout.elapsed.right,
    },
  ]
}
const footer_runs = (
  layout,
  content,
) => [{
  id: 'footer',
  face: 'body',
  tone: 'dim',
  text: `dominux ${VERSION} · ${layout.width}×${layout.height} @ ${format_scale(layout.scale)} · ${
    String(content.state || content.mode || 'boot')
  }`,
  x: layout.footer.x,
  y: layout.footer.y,
  size: layout.bodySize,
  limit: layout.panel.x + layout.panel.width,
}]
const prompt_runs = (layout, content) => {
  const box = layout.prompt, size = layout.bodySize
  const masked = content.masked === '' ? '_' : content.masked, limit = box.x + box.width - box.pad
  return [
    {
      id: 'prompt-tag',
      face: 'body',
      tone: 'accent',
      text: 'AUTHENTICATION',
      x: box.x + box.pad,
      y: box.y + box.pad,
      size,
      limit,
    },
    {
      id: 'prompt',
      face: 'body',
      tone: 'text',
      text: content.message,
      x: box.x + box.pad,
      y: box.y + box.pad + Math.round(size * 2),
      size,
      limit,
    },
    {
      id: 'masked',
      face: 'body',
      tone: 'accent',
      text: masked,
      x: box.x + box.pad,
      y: box.y + box.pad + Math.round(size * 3.6),
      size,
      limit,
    },
    {
      id: 'hint',
      face: 'body',
      tone: 'dim',
      text: HINT,
      x: box.x + box.pad,
      y: box.y + box.height - box.pad - size,
      size,
      limit,
    },
  ]
}
export const splash_runs = ({ width, height, scale = 1, content = {}, text = DEFAULT_WORDMARK, faces = {} }) => {
  const measure = (face) => (face == null ? null : (value, size) => face.width(value, size))
  const layout = splash_layout({
    width,
    height,
    scale,
    text,
    content,
    measure_display: measure(faces.display),
    measure_body: measure(faces.body),
    measure_log: measure(faces.log),
  })
  const runs = [
    ...title_runs(layout, text),
    ...system_runs(layout),
    ...panel_runs(layout, content),
    ...log_runs(layout, content.lines),
    ...progress_runs(layout, content),
    ...footer_runs(layout, content),
  ]
  if (content.message != null) runs.push(...prompt_runs(layout, content))
  return { layout, runs }
}

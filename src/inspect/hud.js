import { create_typeface } from '../bar/typeface.js'
import { draw_text, text_width } from '../bar/bitmap.js'
import { mix } from '../bar/theme.js'

export const HUD_WIDTH = 300
export const HUD_HEIGHT = 120
const PAD = 12
const GRAPH_HEIGHT = 22
const GRAPH_GAP = 6

const number = (value, digits = 1) => Number.isFinite(Number(value)) ? Number(value).toFixed(digits) : '—'
const byte = (value) => {
  const clamped = Math.max(0, Math.min(255, Math.round(Number(value) || 0)))
  return clamped
}
const put = (frame, width, x, y, color, alpha = 1) => {
  if (x < 0 || y < 0 || x >= width) return
  const at = (y * width + x) * 4
  if (at < 0 || at + 3 >= frame.length) return
  if (alpha >= 1) {
    frame[at] = byte(color[2])
    frame[at + 1] = byte(color[1])
    frame[at + 2] = byte(color[0])
    frame[at + 3] = 255
    return
  }
  const keep = 1 - alpha
  frame[at] = Math.round(byte(color[2]) * alpha + frame[at] * keep)
  frame[at + 1] = Math.round(byte(color[1]) * alpha + frame[at + 1] * keep)
  frame[at + 2] = Math.round(byte(color[0]) * alpha + frame[at + 2] * keep)
  frame[at + 3] = 255
}
const rect = (frame, width, height, x, y, w, h, color, alpha = 1) => {
  for (let row = Math.max(0, y); row < Math.min(height, y + h); row++) {
    for (let column = Math.max(0, x); column < Math.min(width, x + w); column++) put(frame, width, column, row, color, alpha)
  }
}
const stroke = (frame, width, height, x, y, w, h, color) => {
  rect(frame, width, height, x, y, w, 1, color)
  rect(frame, width, height, x, y + h - 1, w, 1, color)
  rect(frame, width, height, x, y, 1, h, color)
  rect(frame, width, height, x + w - 1, y, 1, h, color)
}
const bitmap_face = (scale) => ({
  ascent: 8 * scale,
  line_height: 8 * scale,
  width: (text) => text_width(text, scale),
  draw: (frame, width, height, text, x, y, color, limit = Infinity) =>
    draw_text(frame, width, height, String(text), x, y, scale, color, limit),
})
export const create_hud_faces = async () => {
  const small = await create_typeface({ height: 24, scale: 1 })
  const large = await create_typeface({ height: 40, scale: 1 })
  if (small !== null && large !== null) return { small, large }
  return { small: bitmap_face(1), large: bitmap_face(2) }
}

export const hud_model = ({ summary, at = Date.now() }) => {
  const server = summary?.server ?? null
  const head = summary?.head ?? null
  const bars = summary?.bars ?? []
  if (server === null) {
    return {
      title: 'DOMINUX · no server metrics',
      fps: null,
      interval: null,
      detail: 'run: dominux inspect',
      footer: 'waiting for the server snapshot',
      history: [],
      period: 0,
      dropped: 0,
      bars: 0,
    }
  }
  const age = Math.max(0, at - (Number(server.updatedAt) || at))
  const live = head !== null && head.live !== false &&
    (head.lastFlipAt === undefined || at - head.lastFlipAt < 1500)
  const fps = live ? head.fps : 0
  const interval = live ? head.intervalMs : 0
  const detail = `compose ${number(server.compose?.avgMs)} · tick ${number(server.tick?.workMs)} · drop ${
    Math.max(0, Number(head?.dropped) || 0)
  }`
  return {
    title: `DOMINUX · ${head?.name ?? 'head'}${head?.width > 0 ? ` ${head.width}×${head.height}` : ''}`,
    fps: live ? fps : null,
    interval: live ? interval : null,
    detail,
    footer: `${bars.length} bars · ${server.tick?.clients ?? 0} clients · ${number(age / 1000, 1)}s ago`,
    history: Array.isArray(head?.historyMs) ? head.historyMs : [],
    period: Number(head?.periodMs) || 0,
    dropped: Math.max(0, Number(head?.dropped) || 0),
    bars: bars.length,
  }
}

const graph_scene = (frame, width, height, model, palette) => {
  const top = height - PAD - GRAPH_HEIGHT
  const left = PAD
  const right = width - PAD
  const history = model.history.length > 0 ? model.history.slice(-48) : []
  const period = model.period > 0 ? model.period : 16.667
  const ceiling = Math.max(period * 2, ...history, 1)
  const step = (right - left) / Math.max(1, history.length)
  rect(frame, width, height, left, top, right - left, GRAPH_HEIGHT, mix(palette.panel, palette.bg, 0.4), 1)
  const targetY = top + GRAPH_HEIGHT - Math.max(1, Math.round((period / ceiling) * GRAPH_HEIGHT))
  rect(frame, width, height, left, targetY, right - left, 1, palette.dim, 0.55)
  for (let index = 0; index < history.length; index++) {
    const interval = Math.max(0, Number(history[index]) || 0)
    const barHeight = Math.max(1, Math.round((interval / ceiling) * GRAPH_HEIGHT))
    const color = interval > period * 1.5 ? palette.bad : interval > period * 1.15 ? palette.warn : palette.good
    const x = Math.round(left + index * step), barWidth = Math.max(1, Math.ceil(step) - 1)
    rect(frame, width, height, x, top + GRAPH_HEIGHT - barHeight, barWidth, barHeight, color, 0.9)
  }
}

export const render_hud = ({ width = HUD_WIDTH, height = HUD_HEIGHT, palette, faces, summary, at = Date.now() }) => {
  const frame = new Uint8Array(width * height * 4)
  const model = hud_model({ summary, at })
  const background = mix(palette.bg, palette.panel, 0.55)
  rect(frame, width, height, 0, 0, width, height, background)
  stroke(frame, width, height, 0, 0, width, height, palette.border)
  rect(frame, width, height, 0, 0, width, 2, palette.accent, 0.8)
  const small = faces.small, large = faces.large
  const titleY = PAD
  small.draw(frame, width, height, model.title, PAD, titleY, palette.dim, width - PAD * 2)
  const bigY = titleY + small.line_height + 2
  const bigText = model.fps === null ? '— FPS' : `${number(model.fps, 1)} FPS`
  large.draw(frame, width, height, bigText, PAD, bigY, model.fps === null ? palette.dim : palette.accent, width - PAD * 2)
  if (model.interval !== null) {
    const intervalText = `${number(model.interval, 1)} ms`
    const x = width - PAD - large.width(intervalText)
    large.draw(frame, width, height, intervalText, x, bigY, palette.text, width - PAD)
  }
  const detailY = bigY + large.line_height + 2
  small.draw(frame, width, height, model.detail, PAD, detailY, palette.text, width - PAD * 2)
  const footerY = detailY + small.line_height + 1
  small.draw(frame, width, height, model.footer, PAD, footerY, palette.dim, width - PAD * 2)
  graph_scene(frame, width, height, model, palette)
  return {
    pixels: frame,
    width,
    height,
    key: [model.title, bigText, model.interval, model.detail, model.footer, model.history.slice(-8).join(',')].join('|'),
  }
}

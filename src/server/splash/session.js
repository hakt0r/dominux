import { env, readFile } from 'rt:io'
import { font_candidates } from '../../bar/typeface.js'
import { load_font } from '../../bar/font/index.js'
import { palette_of } from '../../bar/theme.js'
import { primary_head } from '../../backend/head-model.js'
import { ensure_session } from 'rt:x11/server/ext/xkb-state.js'
import { the_null } from '../../async.js'
import { clamp01 } from '../numeric.js'
import { BODY_PX, DEFAULT_WORDMARK, DISPLAY_PX, LOG_PX, parse_wordmark } from './layout.js'
import { build_background, render_frame } from './draw.js'
const source_root = () =>
  env('DOMINUX_ROOT') ? `${env('DOMINUX_ROOT')}/share/dominux` : new URL('../../../', import.meta.url).pathname
const load_wordmark = async () => {
  const html = await readFile(`${source_root()}/contrib/wallpaper/dominux.html`, { encoding: 'utf8' }).catch(the_null)
  return html === null ? DEFAULT_WORDMARK : parse_wordmark(html)
}
const load_font_bytes = async () => {
  for (const path of font_candidates()) {
    const bytes = await readFile(path).catch(the_null)
    if (bytes !== null && bytes.length > 0) return bytes
  }
  return null
}
const face_of = (font, size) =>
  font === null ? null : {
    size,
    width: (text, requested = size) => font.measure(String(text ?? ''), requested).width,
    draw: (frame, width, height, text, x, y, color, limit = Infinity, requested = size) => {
      const room = Math.round(limit - x)
      if (room <= 0 || text == null || text === '') return 0
      return font.draw(frame, { text: String(text), x, y, size: requested, color, max_width: room, width, height })
        .width
    },
  }
const primary_bounds = (state) => {
  const head = primary_head(state?.backend)
  if (head != null && head.width > 0 && head.height > 0) return { width: head.width, height: head.height }
  return { width: state?.screen?.width ?? 0, height: state?.screen?.height ?? 0 }
}
const view_of = (state) => {
  const { width, height } = primary_bounds(state)
  const scale = state?.view?.active === true
    ? Number(state.view.scale) || 1
    : (Number(state?.scale?.milli ?? 1000) || 1000) / 1000
  return { width, height, scale }
}
const key_state_mask = (keyboard) => {
  if (keyboard == null) return 0
  const base = (keyboard.shift ? 0x01 : 0) | (keyboard.lock ? 0x02 : 0) | (keyboard.control ? 0x04 : 0) |
    (keyboard.mod1 ? 0x08 : 0) | (keyboard.mod2 ? 0x10 : 0) | (keyboard.mod3 ? 0x20 : 0) |
    (keyboard.mod4 ? 0x40 : 0) | (keyboard.mod5 ? 0x80 : 0)
  return (base | ((keyboard.latchedMods ?? 0) & 0xff) | ((keyboard.lockedMods ?? 0) & 0xff)) & 0xff
}
const key_payload = (state, keycode, pressed) => {
  const keyboard = state.input?.keyboard
  const session = ensure_session(state), keyval = session.keysym !== undefined ? session.keysym(keycode) : 0
  const text = pressed && session.text !== undefined ? session.text(keycode) : ''
  return { keycode, pressed, shift: keyboard?.shift === true, state: key_state_mask(keyboard), keyval, text }
}
export const install_key_capture = (state, splash) => {
  const real = state?.input?.keysDown
  if (real == null) return null
  const keys = {
    add: (keycode) => {
      if (splash.captures_keys() !== true) {
        real.add(keycode)
        return keys
      }
      real.delete(keycode)
      splash.handle_key(key_payload(state, keycode, true))
      return keys
    },
    delete: (keycode) => {
      if (splash.captures_keys() !== true) return real.delete(keycode)
      real.delete(keycode)
      splash.handle_key(key_payload(state, keycode, false))
      return true
    },
    has: (keycode) => real.has(keycode),
    clear: () => real.clear(),
    values: () => real.values(),
    [Symbol.iterator]: () => real[Symbol.iterator](),
    get size() {
      return real.size
    },
  }
  state.input.keysDown = keys
  return keys
}
export const load_splash_assets = async (assets = {}) => {
  const scale = Math.max(0.5, Number(assets.scale) || 1)
  const bytes = await load_font_bytes(), font = bytes === null ? null : load_font(bytes)
  const usable = font instanceof Error ? null : font
  return {
    ...assets,
    text: assets.text ?? await load_wordmark(),
    display: assets.display !== undefined ? assets.display : face_of(usable, Math.round(DISPLAY_PX * scale)),
    body: assets.body !== undefined ? assets.body : face_of(usable, Math.round(BODY_PX * scale)),
    log: assets.log !== undefined ? assets.log : face_of(usable, Math.round(LOG_PX * scale)),
  }
}
const content_of = (boot, askpass, width, height, scale) => {
  const snapshot = boot?.snapshot?.() ?? null
  return {
    lines: Array.isArray(snapshot?.lines) ? snapshot.lines : [],
    seq: Number(snapshot?.seq ?? snapshot?.lines?.length ?? 0) || 0,
    progress: clamp01(snapshot?.progress ?? 0),
    label: String(snapshot?.label ?? ''),
    current: String(snapshot?.current ?? snapshot?.label ?? ''),
    state: String(snapshot?.state ?? ''),
    mode: String(snapshot?.mode ?? ''),
    elapsed: Number(snapshot?.elapsed ?? 0) || 0,
    uptime: Number(snapshot?.uptime ?? 0) || 0,
    host: String(snapshot?.host ?? ''),
    kernel: String(snapshot?.kernel ?? ''),
    width,
    height,
    scale,
    message: askpass?.message ?? null,
    masked: askpass?.masked ?? '',
  }
}
const key_of = (content, dismissed) =>
  [
    content.seq,
    Math.round(content.progress * 1000),
    content.current,
    content.label,
    Math.floor(content.elapsed),
    Math.floor(content.uptime),
    content.host,
    content.kernel,
    content.state,
    content.mode,
    content.message ?? '',
    content.masked.length,
    dismissed ? 'x' : 'o',
  ].join('|')
export const create_splash = ({ state = {}, assets = {} } = {}) => {
  const view = view_of(state)
  const width = Math.max(1, Math.floor(assets.width ?? view.width))
  const height = Math.max(1, Math.floor(assets.height ?? view.height))
  const scale = Math.max(0.5, Number(assets.scale ?? view.scale) || 1)
  const palette = assets.palette ?? palette_of(state?.config?.theme ?? {}), text = assets.text ?? DEFAULT_WORDMARK
  const faces = { display: assets.display ?? null, body: assets.body ?? null, log: assets.log ?? null }
  const boot = assets.boot ?? state.boot ?? null, askpass = assets.askpass ?? state.askpass ?? null
  const on_tick = assets.on_tick ?? null, on_dismiss = assets.on_dismiss ?? null
  let dismissed = false, reason = null, version = 'initial', model = content_of(boot, askpass, width, height, scale)
  let cached = null, background = null
  const release = () => {
    cached = null
    background = null
    faces.display = null
    faces.body = null
    faces.log = null
  }
  const dismiss = (why = 'dismissed') => {
    if (dismissed === true) return true
    dismissed = true
    reason = why
    version = 'dismissed'
    release()
    askpass?.dismiss?.()
    boot?.dismiss?.(why)
    on_dismiss?.(why)
    return true
  }
  const tick = (t = Date.now()) => {
    if (dismissed === false && boot?.dismissed === true) dismiss('ready')
    if (dismissed === true) {
      version = 'dismissed'
      return version
    }
    boot?.update?.(t)
    on_tick?.(t)
    askpass?.poll?.(t)
    model = content_of(boot, askpass, width, height, scale)
    version = key_of(model, dismissed)
    return version
  }
  const frame = (t = Date.now()) => {
    tick(t)
    if (dismissed === true) return null
    if (cached !== null && cached.version === version) return cached
    if (background === null) background = build_background(width, height, palette)
    const pixels = new Uint8Array(width * height * 4)
    render_frame(pixels, width, height, scale, model, faces, palette, text, background)
    cached = { width, height, pixels, version }
    return cached
  }
  return {
    frame,
    tick,
    handle_key: (key) => (dismissed === true || askpass?.active !== true ? false : askpass.handle_key(key) === true),
    prompt: () => askpass?.message ?? null,
    dismiss,
    captures_keys: () => askpass?.active === true,
    get active() {
      return dismissed === false
    },
    get dismissed() {
      return dismissed
    },
    get reason() {
      return reason
    },
    get version() {
      return version
    },
  }
}

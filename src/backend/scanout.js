// scanout — the one rule that allows a fullscreen client buffer to be scanned
// out untouched. Every condition is a correctness guard: a border, a sibling,
// a child or a software cursor means the composed path must keep the frame.

import { absolute_position } from 'rt:x11/server/windows.js'

const INPUT_ONLY = 2
const SCANOUT_DEPTH = 24
const SCANOUT_BPP = 32
const BYTES_PER_PIXEL = 4

const visible = (window) =>
  window !== null && window !== undefined && window.mapped === true && window.class !== INPUT_ONLY

const visible_children = (state, window) =>
  window.children.map((id) => state.resources.get(id)).filter(visible)

const covers_screen = (state, window) => {
  const origin = absolute_position(state, window)
  return origin.x === 0 && origin.y === 0 &&
    window.width === state.screen.width && window.height === state.screen.height &&
    (window.borderWidth ?? 0) === 0
}

// A fullscreen window may sit under a reparenting window manager's frame as long
// as every ancestor covers the screen. Siblings below it are covered by the
// opaque fullscreen layer (a dock such as i3bar); a sibling above would occlude.
const layered_fullscreen = (state, window) => {
  let current = window
  while (current !== null && current !== undefined && current.parent !== 0) {
    if (current !== window && current.mapped !== true) return false
    if (!covers_screen(state, current)) return false
    const parent = state.resources.get(current.parent)
    if (parent === null || parent === undefined) return false
    const children = visible_children(state, parent)
    if (children[children.length - 1] !== current) return false
    current = parent
  }
  return current !== null && current !== undefined && current.id === state.screen.root
}

const blank_cursors = new WeakSet()

// A client that hides the cursor often installs a fully transparent one rather
// than calling XFixesHideCursor; alpha is what the compositor would draw.
const has_ink = (pixels) => {
  if (blank_cursors.has(pixels)) return false
  for (let index = 3; index < pixels.length; index += 4) {
    if (pixels[index] !== 0) return true
  }
  blank_cursors.add(pixels)
  return false
}

export const software_cursor_visible = (state) => {
  if (state.cursorVisible === false) return false
  const backend = state.backend
  if (backend?.cursorInHardware === true || backend?.cursorProxied === true) return false
  if (state.cursor === undefined || state.cursor === null) return false
  const pixels = state.cursorPixels
  if (pixels !== undefined && pixels !== null && has_ink(pixels) === false) return false
  return true
}

const pixmap_scannable = (window, pixmap) =>
  pixmap !== null && pixmap !== undefined && pixmap.type === 'pixmap' &&
  pixmap.fd >= 0 && pixmap.depth === SCANOUT_DEPTH && pixmap.bpp === SCANOUT_BPP &&
  pixmap.width === window.width && pixmap.height === window.height &&
  pixmap.stride >= window.width * BYTES_PER_PIXEL && (pixmap.offsets?.[0] ?? 0) === 0

export const direct_scanout_eligible = (state, window, pixmap) => {
  const backend = state.backend
  if (backend?.directEnabled !== true) return false
  if (backend.headless === true || backend.nested === true) return false
  if (typeof backend.presentDirect !== 'function') return false
  if (visible(window) !== true) return false
  if (window.depth !== SCANOUT_DEPTH || (window.borderWidth ?? 0) !== 0) return false
  if (visible_children(state, window).length > 0) return false
  if (layered_fullscreen(state, window) !== true) return false
  if (software_cursor_visible(state)) return false
  return pixmap_scannable(window, pixmap)
}

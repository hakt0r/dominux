// scanout — the one rule that allows a fullscreen client buffer to be scanned
// out untouched. Every condition is a correctness guard: a border, a sibling,
// a child or a software cursor means the composed path must keep the frame.

import { absolute_position } from 'rt:x11/server/windows.js'
import { get_property } from 'rt:x11/server/properties.js'
import { render_shaped } from 'rt:x11/server/shapes.js'
import { multihead_guard } from './head-model.js'

const INPUT_ONLY = 2
const SCANOUT_DEPTH = 24
const OPAQUE_DEPTH = 32
const SCANOUT_BPP = 32
const BYTES_PER_PIXEL = 4
const OPAQUE_REGION = '_NET_WM_OPAQUE_REGION'
const REJECT_LOG_LIMIT = 64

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

// A depth-32 buffer may be scanned out when the client declared that every
// pixel is opaque: the primary plane has no alpha, and the declaration is what
// makes ignoring the alpha channel correct instead of a visual guess.
const opaque_region_covers = (state, owner, width, height) => {
  const atom = state.atoms?.intern?.(OPAQUE_REGION) ?? 0
  if (!(atom > 0)) return false
  const value = get_property(owner, atom)
  if (value === null || value.format !== 32 || value.type === 0) return false
  const view = new DataView(value.data.buffer, value.data.byteOffset, value.data.byteLength)
  for (let at = 0; at + 16 <= value.data.byteLength; at += 16) {
    if (view.getUint32(at, true) !== 0 || view.getUint32(at + 4, true) !== 0) continue
    if (view.getUint32(at + 8, true) >= width && view.getUint32(at + 12, true) >= height) return true
  }
  return false
}

// Chrome presents its fullscreen content through a child window while the
// opaque declaration lives on the top-level X window. A fullscreen child that
// is the topmost visible layer at every step (layered_fullscreen) is the whole
// declared surface, so an ancestor's declaration covers the presented buffer.
const opaque_declared = (state, window) => {
  let current = window
  while (current !== null && current !== undefined) {
    if (opaque_region_covers(state, current, window.width, window.height)) return true
    current = state.resources.get(current.parent)
  }
  return false
}

// A window's pixels are opaque when its depth has no alpha channel, or when a
// depth-32 client declared that every pixel is opaque. Anything else must keep
// the layers beneath it — the compositor may not skip them.
export const window_opaque = (state, window) => {
  if (window === null || window === undefined) return false
  if (window.depth === SCANOUT_DEPTH) return true
  return window.depth === OPAQUE_DEPTH && opaque_region_covers(state, window, window.width, window.height)
}

const depth_scannable = (state, window, pixmap) =>
  pixmap !== null && pixmap !== undefined &&
  (pixmap.depth === SCANOUT_DEPTH ||
    (pixmap.depth === OPAQUE_DEPTH && window.depth === OPAQUE_DEPTH && opaque_declared(state, window)))

// The kernel framebuffer carries the plane offset, so a non-zero one is the
// same visible plane. add_fb2 rejects an offset the buffer cannot hold.
const pixmap_scannable = (state, window, pixmap) =>
  depth_scannable(state, window, pixmap) && pixmap.type === 'pixmap' &&
  pixmap.fd >= 0 && pixmap.bpp === SCANOUT_BPP &&
  pixmap.width === window.width && pixmap.height === window.height &&
  pixmap.stride >= window.width * BYTES_PER_PIXEL

const depth_eligible = (window) => window.depth === SCANOUT_DEPTH || window.depth === OPAQUE_DEPTH

const pixmap_guard = (state, window, pixmap) => {
  if (pixmap === null || pixmap === undefined) return 'no-pixmap'
  if (pixmap.type !== 'pixmap') return 'type'
  if (!(pixmap.fd >= 0)) return 'fd'
  if (pixmap.bpp !== SCANOUT_BPP) return 'bpp'
  if (pixmap.width !== window.width || pixmap.height !== window.height) return 'size'
  if (pixmap.stride < window.width * BYTES_PER_PIXEL) return 'stride'
  return depth_scannable(state, window, pixmap) ? 'pixmap' : 'alpha'
}

const shaped_chain = (state, window) => {
  for (let current = window; current !== null && current !== undefined; ) {
    if (render_shaped(current)) return true
    if (current.parent === 0) break
    current = state.resources.get(current.parent)
  }
  return false
}

const reject_guard = (state, window, pixmap) => {
  const backend = state.backend
  if (backend?.directEnabled !== true) return 'disabled'
  if (multihead_guard(backend) === true) return 'multihead'
  if (backend.headless === true || backend.nested === true) return 'headless'
  if (typeof backend.presentDirect !== 'function') return 'no-hook'
  if (visible(window) !== true) return 'invisible'
  if (shaped_chain(state, window)) return 'shape'
  if (!depth_eligible(window)) return 'depth'
  if ((window.borderWidth ?? 0) !== 0) return 'border'
  if (visible_children(state, window).length > 0) return 'children'
  if (layered_fullscreen(state, window) !== true) return 'fullscreen'
  if (software_cursor_visible(state)) return 'cursor'
  return pixmap_scannable(state, window, pixmap) === true ? null : pixmap_guard(state, window, pixmap)
}

const reject_fields = (guard, window, pixmap) => ({
  guard,
  window: window?.id,
  depth: window?.depth,
  width: window?.width,
  height: window?.height,
  pixmap: pixmap?.id,
  pixmapDepth: pixmap?.depth,
  bpp: pixmap?.bpp,
  stride: pixmap?.stride,
  offset: pixmap?.offsets?.[0],
  modifier: String(pixmap?.modifier ?? 0n),
})

// One line per window and guard: a rejected fullscreen present runs at the
// panel rate, and the same guard is what would have to change to fix it.
const report_reject = (state, guard, window, pixmap) => {
  const backend = state.backend
  if (backend === null || backend === undefined) return null
  const seen = backend.scanoutRejects ?? (backend.scanoutRejects = new Set())
  const key = `${window?.id}:${guard}`
  if (seen.has(key)) return null
  if (seen.size >= REJECT_LOG_LIMIT) seen.clear()
  seen.add(key)
  console.log(`dominux: scanout:reject ${guard} ${JSON.stringify(reject_fields(guard, window, pixmap))}`)
  return null
}

export const direct_scanout_eligible = (state, window, pixmap) => {
  const guard = reject_guard(state, window, pixmap)
  if (guard === null) return true
  report_reject(state, guard, window, pixmap)
  return false
}

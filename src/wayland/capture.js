import { env } from 'rt:io'
import { noop, the_error, the_null } from '../async.js'
import { load_shim } from '../backend/shim.js'
import { drawable_image } from '../server/drawables.js'
import { renderer_of } from '../server/render_ops.js'
import { EVENT_TYPES } from './events.js'
import { head_outputs } from './outputs.js'
import { transform_size } from './transform.js'

const FAILED_UNKNOWN = 0
const FAILED_BUFFER = 1
const FAILED_STOPPED = 2
const FORMAT_ARGB8888 = 0
export const capture_enabled = (config) => config?.capture !== false
export const screencopy_enabled = (config) => config?.screencopy === true || env('DOMINUX_WAYLAND_SCREENCOPY') === '1'
const output_box = (state, outputId) => {
  const records = head_outputs(state)
  const record = records.find((entry) => entry.id === outputId) ?? records[0] ?? null
  if (record !== null) {
    return { x: record.x, y: record.y, width: record.width, height: record.height, transform: record.transform }
  }
  return {
    x: 0,
    y: 0,
    transform: 0,
    width: Math.max(1, Number(state?.screen?.width) || 1),
    height: Math.max(1, Number(state?.screen?.height) || 1),
  }
}
const window_of_surface = (state, surfaceId) => {
  const entry = state?.waylandSurfaces instanceof Map ? state.waylandSurfaces.get(surfaceId) ?? null : null
  if (entry === null || entry.window === null || entry.window === undefined) return null
  return state.resources?.get?.(entry.window.id) ?? entry.window
}
const source_of = (state, kind, id) => {
  if (kind === 0) {
    const box = output_box(state, id)
    return { kind: 'output', outputId: id, box, transform: box.transform, width: box.width, height: box.height }
  }
  const window = window_of_surface(state, id)
  if (window === null) return null
  return {
    kind: 'toplevel',
    toplevel: id,
    transform: state.waylandSurfaces.get(id)?.bufferTransform ?? 0,
    box: { x: 0, y: 0, width: window.width, height: window.height },
    width: window.width,
    height: window.height,
  }
}
const default_readback = async (state, source) => {
  const renderer = renderer_of(state)
  if (renderer === null) return null
  const target = source.kind === 'output'
    ? (state.resources?.get?.(state.screen?.root) ?? null)
    : window_of_surface(state, source.toplevel)
  const image = target === null ? null : drawable_image(state, target)
  if (image === null) return null
  const pixels = await Promise.resolve(renderer.readback(image, source.box)).catch(the_error)
  return pixels instanceof Error ? null : pixels
}
const default_write_frame = async (command, frame, buffer, pixels, width, height) => {
  const shim = await load_shim().catch(the_null)
  if (shim === null) return -1
  const stride = width * 4
  const size = stride * height
  const pointer = await shim.alloc(size).catch(the_null)
  if (pointer === null) return -1
  await shim.write_bytes(pointer, pixels.subarray(0, size)).catch(noop)
  const result = await Promise.resolve(command(frame, buffer, pointer, width, height, stride)).catch(the_error)
  await shim.free(pointer).catch(noop)
  return result instanceof Error ? -1 : Number(result)
}
export const negotiate_frame = ({ sourceWidth, sourceHeight, transform, bufferWidth, bufferHeight }) => {
  const expected = transform_size(sourceWidth, sourceHeight, transform)
  if (bufferWidth !== expected.width || bufferHeight !== expected.height) {
    return { ok: false, reason: FAILED_BUFFER, transform, width: expected.width, height: expected.height }
  }
  return {
    ok: true,
    reason: -1,
    transform,
    width: expected.width,
    height: expected.height,
    damage: { x: 0, y: 0, width: expected.width, height: expected.height },
  }
}
export const copy_frame_pixels = (pixels, width, height) => {
  if (!(pixels instanceof Uint8Array)) return null
  const size = width * 4 * height
  if (pixels.length >= size) return pixels.subarray(0, size)
  const out = new Uint8Array(size)
  out.set(pixels.subarray(0, Math.min(pixels.length, size)), 0)
  return out
}
export const create_capture_bridge = (state, host = {}, options = {}) => {
  const sessions = new Map()
  const frames = new Map()
  const screencopyFrames = new Map()
  const enabled = options.enabled ?? true
  const screencopy = options.screencopy === true
  const readback = options.readback ?? ((stateValue, source) => default_readback(stateValue, source))
  const write_frame = options.write_frame ??
    ((frame, buffer, pixels, width, height) =>
      default_write_frame((...args) => host.call('capture_write', ...args), frame, buffer, pixels, width, height))
  const write_screencopy = options.write_screencopy ??
    ((frame, buffer, pixels, width, height) =>
      default_write_frame((...args) => host.call('screencopy_write', ...args), frame, buffer, pixels, width, height))
  const call = (name, ...args) => Promise.resolve(host.call?.(name, ...args)).then(Number).catch(the_error)
  const fail_frame = (frame, reason) => {
    frame.state = 'failed'
    frame.reason = reason
    return call('capture_failed', frame.id, reason).then(() => frame)
  }
  const process_frame = async (frame) => {
    const session = sessions.get(frame.session)
    if (session === undefined || session.stopped || session.source === null) return fail_frame(frame, FAILED_STOPPED)
    const negotiation = negotiate_frame({
      sourceWidth: session.source.width,
      sourceHeight: session.source.height,
      transform: session.source.transform,
      bufferWidth: frame.bufferWidth,
      bufferHeight: frame.bufferHeight,
    })
    if (!negotiation.ok) return fail_frame(frame, negotiation.reason)
    const pixels = await Promise.resolve(readback(state, session.source)).catch(the_error)
    if (!(pixels instanceof Uint8Array)) return fail_frame(frame, FAILED_UNKNOWN)
    const bytes = copy_frame_pixels(pixels, negotiation.width, negotiation.height)
    if (bytes === null) return fail_frame(frame, FAILED_UNKNOWN)
    const written = await Promise.resolve(
      write_frame(frame.id, frame.buffer, bytes, negotiation.width, negotiation.height),
    ).catch(the_error)
    if (written instanceof Error || Number(written) < 0) return fail_frame(frame, FAILED_BUFFER)
    await call('capture_damage', frame.id, 0, 0, negotiation.width, negotiation.height)
    await call('capture_ready', frame.id, negotiation.transform)
    Object.assign(frame, {
      state: 'ready',
      width: negotiation.width,
      height: negotiation.height,
      transform: negotiation.transform,
    })
    return frame
  }
  const on_session = (event) => {
    const session = {
      id: event.a,
      kind: event.b === 1 ? 'toplevel' : 'output',
      sourceId: event.c,
      options: Number(event.d) | 0,
      stopped: !enabled,
      frames: new Set(),
    }
    session.source = session.stopped ? null : source_of(state, event.b, event.c)
    sessions.set(session.id, session)
    if (session.source !== null) {
      Promise.resolve(
        host.call?.(
          'capture_session_configure',
          session.id,
          session.source.width,
          session.source.height,
          session.source.transform,
        ),
      ).catch(noop)
    }
    return session
  }
  const on_frame = (event) => {
    const frame = {
      id: event.a,
      session: event.b,
      buffer: event.c,
      bufferWidth: Number(event.width) || 0,
      bufferHeight: Number(event.height) || 0,
      state: 'pending',
    }
    frames.set(frame.id, frame)
    const session = sessions.get(frame.session)
    if (session !== undefined) session.frames.add(frame.id)
    return process_frame(frame)
  }
  const on_cancel = (event) => {
    const session = sessions.get(event.a)
    if (session === undefined) return null
    session.stopped = true
    for (const frameId of session.frames) {
      const frame = frames.get(frameId)
      if (frame !== undefined && frame.state === 'pending') fail_frame(frame, FAILED_STOPPED)
    }
    return session
  }
  const fail_screencopy = async (frame) => {
    frame.state = 'failed'
    await call('screencopy_failed', frame.id)
    return frame
  }
  const on_screencopy_frame = (event) => {
    const frame = { id: event.a, output: event.b, overlayCursor: event.c, state: 'created', buffer: 0 }
    screencopyFrames.set(frame.id, frame)
    if (!screencopy) {
      call('screencopy_failed', frame.id)
      frame.state = 'failed'
      return frame
    }
    const box = output_box(state, event.b)
    frame.box = box
    call('screencopy_buffer', frame.id, FORMAT_ARGB8888, box.width, box.height, box.width * 4)
    return frame
  }
  const on_screencopy_copy = async (event) => {
    const frame = screencopyFrames.get(event.a)
    if (frame === undefined) return null
    if (!screencopy) return fail_screencopy(frame)
    frame.buffer = event.b
    frame.flags = Number(event.c) | 0
    const source = {
      kind: 'output',
      outputId: frame.output,
      box: frame.box,
      width: frame.box.width,
      height: frame.box.height,
      transform: 0,
    }
    const pixels = await Promise.resolve(readback(state, source)).catch(the_error)
    if (!(pixels instanceof Uint8Array)) return fail_screencopy(frame)
    const bytes = copy_frame_pixels(pixels, frame.box.width, frame.box.height)
    const written = await Promise.resolve(
      write_screencopy(frame.id, frame.buffer, bytes, frame.box.width, frame.box.height),
    ).catch(the_error)
    if (written instanceof Error || Number(written) < 0) return fail_screencopy(frame)
    if ((frame.flags & 1) !== 0) await call('screencopy_damage', frame.id, 0, 0, frame.box.width, frame.box.height)
    await call('screencopy_ready', frame.id)
    frame.state = 'ready'
    return frame
  }
  const handle = (event) => {
    if (event.type === EVENT_TYPES.CAPTURE_SESSION) return on_session(event)
    if (event.type === EVENT_TYPES.CAPTURE_FRAME) return on_frame(event)
    if (event.type === EVENT_TYPES.CAPTURE_CANCEL) return on_cancel(event)
    if (event.type === EVENT_TYPES.SCREENCOPY_FRAME) return on_screencopy_frame(event)
    if (event.type === EVENT_TYPES.SCREENCOPY_COPY) return on_screencopy_copy(event)
    return null
  }
  return {
    handle,
    sessions,
    frames,
    screencopyFrames,
    stop: () => {
      sessions.clear()
      frames.clear()
      screencopyFrames.clear()
      return null
    },
    state_of: () => ({
      sessions: sessions.size,
      frames: frames.size,
      screencopy: screencopyFrames.size,
      enabled,
      screencopyEnabled: screencopy,
    }),
  }
}

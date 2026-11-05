// session-greeter — the rig's entry for the graphical greeter. The real
// src/greeter/main.js exports run_greeter but has no CLI (its CLI lives in
// tools/, which the initramfs does not stage), so this adds only the flags the
// rig needs and announces the first painted frame. It also paints through X
// PutImage when the guest's WebGPU path cannot export a dma-buf: the greeter,
// its model, its painter and its PAM login are the ones the display manager
// runs; only the frame transport is CPU-side.

import { env } from 'rt:io'
import { args, exit } from 'rt:os'
import { connect } from 'rt:x11'
import { create_gc, put_image, request } from 'rt:x11/wire.js'
import { load_shim } from '../src/backend/shim.js'
import { run_greeter } from '../src/greeter/main.js'
import { open_surface } from '../src/greeter/surface.js'

const TRANSPORT = Object.freeze({ AUTO: 'auto', GPU: 'gpu', PUTIMAGE: 'putimage' })
const SHOW_TIMEOUT_MS = 4000
const REQUEST_ROOM = 262144
const GET_INPUT_FOCUS = 43
const the_error = (error) => error
const as_false = () => false

const value_of = (list, flag) => {
  const at = list.indexOf(flag)
  return at >= 0 && at + 1 < list.length ? list[at + 1] : null
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const putimage_presenter = async (socket) => {
  const shim = await load_shim()
  const connection = await connect({ socket, shim })
  const gc = connection.id_base | 1
  await connection.send(create_gc(gc, connection.root))
  const present = async (surface, frame) => {
    const stride = surface.width * 4
    const rows = Math.max(1, Math.floor((REQUEST_ROOM - 64) / stride))
    for (let y = 0; y < surface.height; y += rows) {
      const height = Math.min(rows, surface.height - y)
      const bytes = frame.subarray(y * stride, (y + height) * stride)
      await connection.send(put_image({
        drawable: surface.window,
        gc,
        width: surface.width,
        height,
        dst_y: y,
        depth: connection.depth,
        bytes,
      }))
    }
    await connection.roundtrip(request(GET_INPUT_FOCUS, 0, new Uint8Array(0)))
    return true
  }
  return { present }
}

const announcing = (open, transport) => async (spec) => {
  const surface = await open(spec)
  const gpu = surface.present
  let fallback = null
  let painted = false
  let mode = transport

  const through_fallback = async (frame) => {
    if (fallback === null) fallback = await putimage_presenter(spec.socket)
    return fallback.present(surface, frame)
  }

  const paint = async (frame) => {
    if (mode === TRANSPORT.PUTIMAGE) return through_fallback(frame)
    const shown = await Promise.race([
      Promise.resolve().then(() => gpu(frame)).catch(the_error),
      delay(SHOW_TIMEOUT_MS).then(as_false),
    ])
    if (shown === true) return true
    if (mode === TRANSPORT.GPU) return false
    mode = TRANSPORT.PUTIMAGE
    console.error('DOMINUX_MARKER: GREETER_TRANSPORT putimage')
    return through_fallback(frame)
  }

  surface.present = async (frame) => {
    const shown = await paint(frame).catch(the_error)
    if (shown === true && painted === false) {
      painted = true
      console.error('DOMINUX_MARKER: GREETER_FIRST_FRAME')
    }
    return shown === true
  }
  return surface
}

const argv = args().slice(1)
const transport = value_of(argv, '--transport') ?? env('SESSION_GREETER_TRANSPORT') ?? TRANSPORT.AUTO
const code = await run_greeter({
  display: value_of(argv, '--display') ?? ':0',
  scale: value_of(argv, '--scale'),
  surface_of: announcing(open_surface, TRANSPORT[String(transport).toUpperCase()] ?? TRANSPORT.AUTO),
}).catch(the_error)

if (code instanceof Error) {
  console.error(`session-greeter: ${code.message}`)
  exit(1)
}
if (typeof code === 'number' && code !== 0) exit(code)

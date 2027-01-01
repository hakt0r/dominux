import { connect } from 'rt:x11'
import { FD, waitAny } from 'rt:os'
import {
  change_window_attributes,
  concat,
  configure_window,
  create_colormap,
  create_gc,
  create_window,
  CW_OVERRIDE_REDIRECT,
  EVENT_MASK,
  get_input_focus,
  get_keyboard_mapping,
  grab_keyboard,
  grab_pointer,
  keyboard_mapping,
  map_window,
  put_image,
  request,
  select_input,
  u16,
  u32,
  ungrab_keyboard,
  ungrab_pointer,
  unmap_window,
} from 'rt:x11/wire.js'
import { pixel_of, visual_for_depth } from '../bar/x11.js'
import { create_frames } from '../x11p/frames.js'
import { hotkey_requests, is_toggle_key, ungrab_key } from './hotkey.js'
import { create_key_translator } from './keymap.js'
import { as_false, as_true, the_error, the_null } from '../async.js'
const FIRST_KEYCODE = 8, KEYCODE_COUNT = 248, FALLBACK_BACKGROUND = '#08080f', ARGB_DEPTH = 32, COLORMAP_ID = 2
const BLANK_CURSOR_OFFSET = 0x0f0000, CREATE_PIXMAP = 53, CREATE_CURSOR = 93, FREE_CURSOR = 95, FREE_GC = 60
const FREE_PIXMAP = 54, READ_EVENTS = FD.READABLE | FD.HANGUP | FD.ERROR
const wait_events = async (connection, ms, options = {}) => {
  const fd = Number(connection?.fd)
  if (!Number.isInteger(fd) || fd < 0) return typeof connection?.wait === 'function' ? connection.wait(ms) : false
  const settings = {}
  if (ms !== undefined && ms !== null && Number.isFinite(Number(ms))) settings.timeout = Math.max(0, Math.ceil(Number(ms)))
  if (options.signal !== undefined && options.signal !== null) settings.signal = options.signal
  const ready = await waitAny([{ fd, events: READ_EVENTS }], settings).catch(the_error)
  return Array.isArray(ready) && ready.length > 0
}
export const open_surface = async (
  {
    socket,
    width,
    height,
    title = 'dominux launcher',
    background = FALLBACK_BACKGROUND,
    visible = true,
    connect_of = connect,
    frames = null,
  },
) => {
  const connection = await connect_of({ socket }),
    { screen } = connection
  const window = connection.id_base | 1, colormap = connection.id_base | COLORMAP_ID,
    x = Math.max(0, Math.floor((screen.width - width) / 2)),
    y = Math.max(0, Math.floor((screen.height - height) / 3))
  const visual = visual_for_depth(screen.depths, ARGB_DEPTH), argb = visual !== 0,
    depth = argb ? ARGB_DEPTH : connection.depth
  const aux = (offset) => (connection.id_base | (BLANK_CURSOR_OFFSET + offset)) >>> 0
  const blank = { pixmap: aux(0), gc: aux(1), cursor: aux(2) }
  let blank_cursor = 0, grabbed = false
  const blank_cursor_packets = () => [
    request(CREATE_PIXMAP, 1, concat([
      u32(blank.pixmap), u32(connection.root), u16(1), u16(1),
    ])),
    create_gc(blank.gc, blank.pixmap),
    put_image({
      drawable: blank.pixmap,
      gc: blank.gc,
      width: 1,
      height: 1,
      dst_y: 0,
      depth: 1,
      bytes: Uint8Array.of(0),
    }),
    request(CREATE_CURSOR, 0, concat([
      u32(blank.cursor), u32(blank.pixmap), u32(0),
      u16(0), u16(0), u16(0), u16(0), u16(0), u16(0), u16(0), u16(0),
    ])),
  ]
  const ensure_blank_cursor = async () => {
    if (blank_cursor !== 0) return blank_cursor
    const sent = await connection.send(concat(blank_cursor_packets())).catch(the_error)
    if (sent instanceof Error) return 0
    blank_cursor = blank.cursor
    return blank_cursor
  }
  const free_blank_cursor = async () => {
    if (blank_cursor === 0) return
    blank_cursor = 0
    await connection.send(concat([
      request(FREE_CURSOR, 0, u32(blank.cursor)),
      request(FREE_GC, 0, u32(blank.gc)),
      request(FREE_PIXMAP, 0, u32(blank.pixmap)),
    ])).catch(the_error)
  }
  const ungrab = () => {
    grabbed = false
    return connection.send(concat([ungrab_keyboard(), ungrab_pointer()])).catch(the_error)
  }
  const canvas = frames ?? create_frames({ connection_of: async () => connection })
  await connection.send(
    concat([
      ...(argb ? [create_colormap({ colormap, window: connection.root, visual })] : []),
      create_window({
        window,
        parent: connection.root,
        x,
        y,
        width,
        height,
        background: argb ? 0 : pixel_of(background),
        visual,
        colormap: argb ? colormap : undefined,
        depth,
      }),
      change_window_attributes(window, CW_OVERRIDE_REDIRECT, [1]),
      select_input(window, EVENT_MASK.KEY_PRESS | EVENT_MASK.EXPOSURE),
      ...(visible ? [map_window(window), configure_window(window, { stack_mode: 0 })] : []),
      ...blank_cursor_packets(),
    ]),
  )
  blank_cursor = blank.cursor
  let mapping = null, hotkey = null
  const translator = create_key_translator()
  const first_keycode = connection.min_keycode ?? FIRST_KEYCODE
  const last_keycode = connection.max_keycode ?? (FIRST_KEYCODE + KEYCODE_COUNT - 1)
  const keycode_count = Math.max(1, Math.min(KEYCODE_COUNT, last_keycode - first_keycode + 1))
  const keymap_request = () => connection.roundtrip(get_keyboard_mapping(first_keycode, keycode_count))
  const remember_keymap = (reply) => {
    mapping = { first: first_keycode, ...keyboard_mapping(reply) }
    return mapping
  }
  const keymap = async () => {
    if (mapping !== null) return mapping
    return remember_keymap(await keymap_request())
  }
  const eager_keymap = keymap_request().then(remember_keymap, the_null)
  await Promise.all([canvas.warm().catch(the_error), eager_keymap])
  const hotkey_packets_for = (bound, build) => {
    const packets = []
    for (const keycode of bound.keycodes) {
      for (const modifiers of bound.modifiers) packets.push(build({ window: connection.root, keycode, modifiers }))
    }
    return concat(packets)
  }
  const ungrab_hotkey = async () => {
    if (hotkey === null) return
    const bound = hotkey
    hotkey = null
    await connection.send(hotkey_packets_for(bound, ungrab_key)).catch(the_error)
  }
  const grab_hotkey = async () => {
    if (hotkey !== null) return true
    const map = await keymap(), wanted = hotkey_requests(map, connection.root)
    if (wanted.packets.length === 0) return false
    await connection.send(concat(wanted.packets))
    const ok = await connection.roundtrip(get_input_focus()).then(as_true, as_false)
    if (!ok) {
      await connection.send(hotkey_packets_for(wanted, ungrab_key)).catch(the_error)
      return false
    }
    hotkey = { keycodes: wanted.keycodes, modifiers: wanted.modifiers }
    return true
  }
  const refresh_hotkey = async () => {
    const previous = hotkey
    if (previous === null) return
    hotkey = null
    await connection.send(hotkey_packets_for(previous, ungrab_key)).catch(the_error)
    await grab_hotkey().catch(as_false)
  }
  const present = async (frame, options = {}) => {
    const shown = await canvas.present({
      window,
      depth,
      width,
      height,
      stride: width * 4,
      bytes: frame,
      top: 0,
    }).catch(the_error)
    if (shown instanceof Error || shown === false) return false
    const tail = options.map === true
      ? [map_window(window), configure_window(window, { stack_mode: 0 })]
      : options.unmap === true ? [unmap_window(window)] : []
    if (tail.length > 0) await connection.send(concat(tail))
    return true
  }
  const pump = async () => {
    const messages = []
    let remapped = false, released = null
    for (const event of await connection.pump()) {
      if (event.type === 34) {
        mapping = null
        translator.reset()
        remapped = true
        released = null
        continue
      }
      if (event.type === 3) {
        released = { keycode: event.keycode, time: event.time }
        continue
      }
      if (event.type === 2) {
        const message = translator.key(await keymap(), event)
        const repeated = released !== null && is_toggle_key(message.keyval, message.state) &&
          released.keycode === event.keycode && released.time === event.time
        released = null
        if (!repeated) messages.push(message)
        continue
      }
      released = null
      if (event.type === 12 || event.type === 0) messages.push(event)
    }
    if (remapped) await refresh_hotkey()
    return messages
  }
  return {
    width,
    height,
    title,
    window,
    screen: { width: screen.width, height: screen.height },
    present,
    pump,
    grab: async () => {
      if (grabbed) return true
      await keymap()
      const keyboard = await connection.roundtrip(grab_keyboard({ window })).catch(the_null)
      if (keyboard === null || keyboard[1] !== 0) return false
      const cursor = await ensure_blank_cursor()
      if (cursor === 0) {
        await connection.send(ungrab_keyboard()).catch(the_error)
        return false
      }
      const pointer = await connection.roundtrip(grab_pointer({
        window,
        event_mask: EVENT_MASK.BUTTON_PRESS | EVENT_MASK.BUTTON_RELEASE | EVENT_MASK.POINTER_MOTION,
        cursor,
      })).catch(the_null)
      if (pointer === null || pointer[1] !== 0) {
        await connection.send(ungrab_keyboard()).catch(the_error)
        return false
      }
      grabbed = true
      return true
    },
    ungrab,
    grab_hotkey,
    ungrab_hotkey,
    map: () => connection.send(map_window(window)),
    unmap: () => connection.send(unmap_window(window)),
    close: async () => {
      if (grabbed) await ungrab()
      await free_blank_cursor()
      await ungrab_hotkey()
      await canvas.close().catch(the_error)
      return connection.close()
    },
    alive: () => connection.alive(),
    fd: connection.fd,
    wait: (ms, options) => wait_events(connection, ms, options),
  }
}

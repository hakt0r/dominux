import {
  CHANGE_ATTRIBUTES,
  CHANGE_PROPERTY,
  concat,
  CONFIGURE_WINDOW,
  CONVERT_SELECTION,
  CREATE_WINDOW,
  DAMAGE_FIRST_EVENT,
  DAMAGE_MAJOR,
  decoder,
  DELETE_PROPERTY,
  DESTROY_WINDOW,
  encoder,
  error_reply,
  fake_shim,
  GET_GEOMETRY,
  GET_IMAGE,
  GET_INPUT_FOCUS,
  GET_KEYBOARD_MAPPING,
  GET_PROPERTY,
  GET_SELECTION_OWNER,
  GET_WINDOW_ATTRIBUTES,
  GRAB_POINTER,
  i16_at,
  i32_at,
  INTERN_ATOM,
  MAP_WINDOW,
  peer_config,
  PUT_IMAGE,
  QUERY_EXTENSION,
  QUERY_TREE,
  reply,
  ROOT,
  SEND_EVENT,
  SET_SELECTION_OWNER,
  sleep,
  SOURCE_XID,
  temp_root,
  TOKEN,
  u16_at,
  u32_at,
  u32_bytes,
  UNGRAB_POINTER,
  wait_for,
  WINDOW,
  WINDOW_META,
  XI_MAJOR,
  XTEST_MAJOR,
} from './mesh-e2e-helpers.js'

export const create_roundtrip =
  ({ state, atom_of, property_reply, keymap_reply, devices_reply }) => async (connection, packet) => {
    const opcode = packet[0]
    const data = packet[1]
    if (opcode === QUERY_EXTENSION) {
      const length = u16_at(packet, 4)
      const name = decoder.decode(packet.subarray(8, 8 + length))
      const bytes = reply(0, 32)
      if (name === 'DAMAGE') {
        bytes[8] = 1
        bytes[9] = DAMAGE_MAJOR
        bytes[10] = DAMAGE_FIRST_EVENT
      } else if (name === 'XInputExtension') {
        bytes[8] = 1
        bytes[9] = XI_MAJOR
      } else if (name === 'XTEST') {
        bytes[8] = 1
        bytes[9] = XTEST_MAJOR
      }
      return bytes
    }
    if (opcode === INTERN_ATOM) {
      const length = u16_at(packet, 4)
      const name = decoder.decode(packet.subarray(8, 8 + length))
      const bytes = reply(0, 32)
      bytes.set(u32_bytes([atom_of(name)]), 8)
      return bytes
    }
    if (opcode === GET_WINDOW_ATTRIBUTES) {
      const window = u32_at(packet, 4)
      const record = state.windows.get(window)
      if (record === undefined) return error_reply()
      const bytes = reply(0, 44)
      bytes.set(u32_bytes([0x21]), 8)
      bytes.set(Uint8Array.of(1, 0), 12)
      bytes[26] = record.map_state
      bytes[27] = record.override_redirect ? 1 : 0
      return bytes
    }
    if (opcode === GET_GEOMETRY) {
      const window = u32_at(packet, 4)
      const record = state.windows.get(window)
      if (record === undefined) return error_reply()
      const bytes = reply(record.depth, 32)
      const view = new DataView(bytes.buffer)
      view.setUint32(8, ROOT, true)
      view.setInt16(12, record.x, true)
      view.setInt16(14, record.y, true)
      view.setUint16(16, record.width, true)
      view.setUint16(18, record.height, true)
      view.setUint16(20, record.border, true)
      return bytes
    }
    if (opcode === GET_PROPERTY) {
      return property_reply(
        u32_at(packet, 4),
        u32_at(packet, 8),
        u32_at(packet, 12),
        u32_at(packet, 16),
        u32_at(packet, 20),
      )
    }
    if (opcode === QUERY_TREE) {
      const window = u32_at(packet, 4)
      const children = window === ROOT ? state.tree : []
      const bytes = reply(0, 32 + children.length * 4)
      const view = new DataView(bytes.buffer)
      view.setUint32(8, ROOT, true)
      view.setUint32(12, window === ROOT ? 0 : ROOT, true)
      view.setUint16(16, children.length, true)
      children.forEach((child, index) => view.setUint32(32 + index * 4, child, true))
      return bytes
    }
    if (opcode === GET_IMAGE) {
      const drawable = u32_at(packet, 4)
      const x = i16_at(packet, 8)
      const y = i16_at(packet, 10)
      const width = u16_at(packet, 12)
      const height = u16_at(packet, 14)
      const record = state.windows.get(drawable)
      if (record === undefined) return error_reply()
      const bytes = reply(record.depth, 32 + width * height * 4)
      bytes.set(u32_bytes([0x21]), 8)
      for (let row = 0; row < height; row++) {
        for (let column = 0; column < width; column++) {
          const source_x = Math.max(0, Math.min(record.width - 1, x + column))
          const source_y = Math.max(0, Math.min(record.height - 1, y + row))
          const from = (source_y * record.width + source_x) * 4
          const to = 32 + (row * width + column) * 4
          bytes.set(record.pixels.subarray(from, from + 4), to)
        }
      }
      return bytes
    }
    if (opcode === GET_KEYBOARD_MAPPING) return keymap_reply()
    if (opcode === GET_SELECTION_OWNER) {
      const selection = u32_at(packet, 4)
      const bytes = reply(0, 32)
      bytes.set(u32_bytes([state.selection_owners.get(selection) ?? 0]), 8)
      return bytes
    }
    if (opcode === GRAB_POINTER) return reply(0, 32)
    if (opcode === GET_INPUT_FOCUS) return reply(0, 32)
    if (opcode === DAMAGE_MAJOR && data === 0) {
      const bytes = reply(0, 32)
      bytes.set(u32_bytes([1]), 8)
      bytes.set(u32_bytes([1]), 12)
      return bytes
    }
    if (opcode === XI_MAJOR) {
      if (data === 47) {
        const bytes = reply(0, 32)
        const view = new DataView(bytes.buffer)
        view.setUint16(8, 2, true)
        view.setUint16(10, 4, true)
        return bytes
      }
      if (data === 48) return devices_reply()
    }
    return reply(0, 32)
  }

export const create_send = ({ state, add_window, property_map }) => async (connection, packet) => {
  const opcode = packet[0]
  const data = packet[1]
  if (opcode === CREATE_WINDOW) {
    const window = u32_at(packet, 4)
    const parent = u32_at(packet, 8)
    let pos = 32
    const mask = u32_at(packet, 28)
    let override = false
    let event_mask = 0
    if ((mask & 0x0002) !== 0) pos += 4
    if ((mask & 0x0200) !== 0) {
      override = u32_at(packet, pos) === 1
      pos += 4
    }
    if ((mask & 0x0800) !== 0) event_mask = u32_at(packet, pos)
    const record = add_window(window, {
      x: i16_at(packet, 12),
      y: i16_at(packet, 14),
      width: u16_at(packet, 16),
      height: u16_at(packet, 18),
      border: u16_at(packet, 20),
      override_redirect: override,
      map_state: 0,
    })
    record.parent = parent
    record.event_mask = event_mask
    state.created.push({ window, parent, role: connection.role })
    return
  }
  if (opcode === DESTROY_WINDOW) {
    const window = u32_at(packet, 4)
    state.windows.delete(window)
    state.destroyed.push({ window, role: connection.role })
    return
  }
  if (opcode === MAP_WINDOW) {
    const record = state.windows.get(u32_at(packet, 4))
    if (record !== undefined) record.map_state = 2
    return
  }
  if (opcode === CONFIGURE_WINDOW) {
    const record = state.windows.get(u32_at(packet, 4))
    const mask = u16_at(packet, 8)
    let pos = 12
    for (const [bit, key] of [[1, 'x'], [2, 'y'], [4, 'width'], [8, 'height'], [16, 'border']]) {
      if ((mask & bit) === 0) continue
      const value = (key === 'x' || key === 'y') ? i32_at(packet, pos) : u32_at(packet, pos)
      if (record !== undefined) record[key] = value
      pos += 4
    }
    return
  }
  if (opcode === CHANGE_ATTRIBUTES) {
    const record = state.windows.get(u32_at(packet, 4))
    const mask = u32_at(packet, 8)
    if (record !== undefined && (mask & 0x800) !== 0) record.event_mask = u32_at(packet, 12)
    return
  }
  if (opcode === CHANGE_PROPERTY) {
    const window = u32_at(packet, 4)
    const property = u32_at(packet, 8)
    const type = u32_at(packet, 12)
    const format = packet[16]
    const count = u32_at(packet, 20)
    const unit = format === 32 ? 4 : format === 16 ? 2 : 1
    property_map(window).set(property, { type, format, data: packet.slice(24, 24 + count * unit) })
    return
  }
  if (opcode === DELETE_PROPERTY) {
    property_map(u32_at(packet, 4)).delete(u32_at(packet, 8))
    return
  }
  if (opcode === SET_SELECTION_OWNER) {
    const window = u32_at(packet, 4)
    const selection = u32_at(packet, 8)
    state.selection_owners.set(selection, window)
    state.selection_calls.push({ window, selection, role: connection.role })
    return
  }
  if (opcode === CONVERT_SELECTION) {
    state.selection_calls.push({
      convert: true,
      requestor: u32_at(packet, 4),
      selection: u32_at(packet, 8),
      target: u32_at(packet, 12),
      property: u32_at(packet, 16),
    })
    return
  }
  if (opcode === SEND_EVENT) {
    state.sent_events.push({ destination: u32_at(packet, 4), event: packet.slice(12, 44) })
    return
  }
  if (opcode === PUT_IMAGE) {
    const drawable = u32_at(packet, 4)
    const width = u16_at(packet, 12)
    const height = u16_at(packet, 14)
    const dst_x = i16_at(packet, 16)
    const dst_y = i16_at(packet, 18)
    const bytes = packet.slice(24)
    state.put_images.push({ window: drawable, width, height, x: dst_x, y: dst_y, depth: packet[21], bytes })
    const record = state.windows.get(drawable)
    if (record !== undefined) {
      for (let row = 0; row < height; row++) {
        const target_y = dst_y + row
        if (target_y < 0 || target_y >= record.height) continue
        for (let column = 0; column < width; column++) {
          const target_x = dst_x + column
          if (target_x < 0 || target_x >= record.width) continue
          const from = (row * width + column) * 4
          const to = (target_y * record.width + target_x) * 4
          record.pixels.set(bytes.subarray(from, from + 4), to)
        }
      }
    }
    return
  }
  if (opcode === DAMAGE_MAJOR) {
    if (data === 1) {
      const damage = u32_at(packet, 4)
      state.damages.set(damage, { drawable: u32_at(packet, 8), level: packet[12] })
    } else if (data === 2) {
      state.damages.delete(u32_at(packet, 4))
    } else if (data === 3) {
      state.subtractions.push(u32_at(packet, 4))
    }
    return
  }
  if (opcode === XI_MAJOR) {
    if (data === 43) {
      const count = u16_at(packet, 4)
      let pos = 8
      for (let index = 0; index < count; index++) {
        const kind = u16_at(packet, pos)
        const words = u16_at(packet, pos + 2)
        if (kind === 1) {
          const name_length = u16_at(packet, pos + 4)
          const name = decoder.decode(packet.subarray(pos + 8, pos + 8 + name_length))
          const pointer = state.next_master++
          const keyboard = state.next_master++
          state.devices.push({ id: pointer, use: 1, attachment: keyboard, name })
          state.devices.push({ id: keyboard, use: 2, attachment: pointer, name })
          state.hierarchy.push({ kind: 'add', name, pointer, keyboard })
        }
        pos += Math.max(1, words) * 4
      }
    } else if (data === 41) {
      state.warps.push({
        deviceid: u16_at(packet, 32),
        window: u32_at(packet, 8),
        x: i32_at(packet, 24) / 65536,
        y: i32_at(packet, 28) / 65536,
      })
    } else if (data === 49) {
      state.focus.push({ window: u32_at(packet, 4), deviceid: u16_at(packet, 12) })
    }
    return
  }
  if (opcode === 41) {
    state.warps.push({
      core: true,
      window: u32_at(packet, 8),
      x: i16_at(packet, 20),
      y: i16_at(packet, 22),
    })
    return
  }
  if (opcode === 42) {
    state.focus.push({ window: u32_at(packet, 4) })
    return
  }
  if (opcode === XTEST_MAJOR && data === 2) {
    state.fake_inputs.push({
      type: packet[4],
      detail: packet[5],
      deviceid: packet[35],
      x: i16_at(packet, 24),
      y: i16_at(packet, 26),
    })
    return
  }
  if (opcode === UNGRAB_POINTER) return
}

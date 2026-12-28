// wayland-data — mime mapping and the clipboard ownership state machine.

import { selection_request_event } from 'rt:x11/server/protocol/events.js'
import { create_state } from '../src/server/state.js'
import { change_property } from 'rt:x11/server/properties.js'
import { decode_local_event } from 'rt:x11/server/selections.js'
import { create_data_bridge, TEXT_UTF8 } from '../src/wayland/data.js'
import { EVENT_TYPES } from '../src/wayland/events.js'

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const LOCAL_WINDOW = 0x7ff0
const REQUESTOR = 0x7ff1
const OWNER_WINDOW = 0x5001
const OWNER_CLIENT = 5

const fake_selections = () => {
  const owners = new Map()
  const local = new Set()
  const installed = new Map()
  let window = null
  return {
    owners,
    local,
    installed,
    get_owner: (_state, selection) => owners.get(selection) ?? null,
    is_local_owner: (_state, selection) => local.has(selection),
    install_local_owner: (_state, selection, time, handler) => {
      local.add(selection)
      installed.set(selection, handler)
      owners.set(selection, { owner: LOCAL_WINDOW, time })
      return LOCAL_WINDOW
    },
    clear_local_owner: (_state, selection) => {
      local.delete(selection)
      owners.delete(selection)
    },
    requestor_window: (state) => {
      if (window === null) {
        window = { type: 'window', id: REQUESTOR, owner: 0x7ff2, properties: new Map(), children: [] }
        state.resources.set(window.id, window)
      }
      return window
    },
    decode_local_event,
  }
}

const fake_io = (chunks = []) => {
  const memory = new Map()
  let next = 1
  let index = 0
  return {
    memory,
    alloc: async (size) => {
      const pointer = next++
      memory.set(pointer, new Uint8Array(size))
      return pointer
    },
    free: async (pointer) => memory.delete(pointer),
    write_bytes: async (pointer, bytes) => memory.set(pointer, bytes.slice()),
    read_bytes: async (pointer, size) => (memory.get(pointer) ?? new Uint8Array(size)).slice(0, size),
    read: async (_fd, pointer) => {
      if (index >= chunks.length) return 0
      const chunk = chunks[index++]
      memory.set(pointer, chunk.slice())
      return chunk.length
    },
    close: async () => 0,
    set_nonblock: async () => 0,
  }
}

const fake_host = () => {
  const calls = []
  const supplies = []
  const answers = new Map()
  return {
    calls,
    supplies,
    answer: (name, handler) => answers.set(name, handler),
    call: (name, ...args) => {
      calls.push([name, ...args])
      const handler = answers.get(name)
      return Promise.resolve(handler === undefined ? 0 : handler(...args))
    },
  }
}

const setup = (chunks = []) => {
  const state = create_state({ width: 200, height: 200 })
  const selections = fake_selections()
  const host = fake_host()
  const io = fake_io(chunks)
  const bridge = create_data_bridge(state, host, { selections, io })
  return { state, selections, host, io, bridge }
}

const add_client = (state, id) => {
  const client = { id, sequence: 5, little: true, out: [], outFds: [], closed: false }
  state.clients.push(client)
  return client
}

const add_window = (state, id, owner) => {
  const window = { type: 'window', id, owner, properties: new Map(), children: [] }
  state.resources.set(id, window)
  return window
}

const offer_and_select = (bridge, { offer = 7, mimes = [TEXT_UTF8, 'image/png'] } = {}) => {
  bridge.handle({ type: EVENT_TYPES.DATA_OFFER, a: offer, b: 1, text: mimes.join('\n') })
  bridge.handle({ type: EVENT_TYPES.DATA_OFFER_DONE, a: offer })
  bridge.handle({ type: EVENT_TYPES.SELECTION, a: offer })
}

const request_bytes = (state, { requestor, property, target }) =>
  selection_request_event(0, {
    time: 1,
    owner: LOCAL_WINDOW,
    requestor,
    selection: state.atoms.intern('CLIPBOARD'),
    target: state.atoms.intern(target),
    property: state.atoms.intern(property),
  }, true)

const atoms_bytes = (ids) => {
  const bytes = new Uint8Array(ids.length * 4)
  const view = new DataView(bytes.buffer)
  ids.forEach((id, index) => view.setUint32(index * 4, id, true))
  return bytes
}

const finish_targets = async (state, selections, bridge, owner, names) => {
  const request = owner.out.at(-1)
  const view = new DataView(request.buffer, request.byteOffset, request.byteLength)
  const property = view.getUint32(24, true)
  const requestor = selections.requestor_window(state)
  const ids = names.map((name) => state.atoms.intern(name))
  change_property(state, requestor, property, state.atoms.intern('ATOM'), 32, atoms_bytes(ids), 0)
  await bridge.sync()
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

export {
  add_client,
  add_window,
  atoms_bytes,
  decoder,
  encoder,
  fake_host,
  fake_io,
  fake_selections,
  finish_targets,
  LOCAL_WINDOW,
  offer_and_select,
  OWNER_CLIENT,
  OWNER_WINDOW,
  request_bytes,
  REQUESTOR,
  settle,
  setup,
}

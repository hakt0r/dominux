// tray audio pipewire backend — dxpw_* symbol wrapper and selector fallback.

import { assert, test } from 'test:runner'
import { create_audio_backend, select_backend } from '../src/tray/audio/backend.js'
import { create_native_backend } from '../src/tray/audio/backend_pipewire.js'

const encoder = new TextEncoder()

const pipewire_shim = (snapshot, options = {}) => {
  const snapshot_text = snapshots_of(snapshot)
  const error_text = options.error ?? 'pipewire unavailable'
  const calls = []
  const buffers = new Map()
  const errors = encoder.encode(`${error_text}\0`)
  const levels = new Float32Array([0.25, 0.5, 0.75, 1])
  let next_ptr = 3000
  const shim = {
    calls,
    closed: false,
    alloc: async (size) => {
      const ptr = next_ptr
      next_ptr += 1
      buffers.set(ptr, new Uint8Array(Number(size)))
      return ptr
    },
    free: async (ptr) => {
      buffers.delete(ptr)
      return null
    },
    lib: {
      symbol: async (name) => ({
        call: async (...args) => {
          calls.push([name, ...args])
          if (name === 'dxpw_open') return 0
          if (name === 'dxpw_close') {
            shim.closed = true
            return undefined
          }
          if (name === 'dxpw_buffer') return 1000
          if (name === 'dxpw_snapshot') return options.snapshot_rc ?? snapshot_text.length
          if (name === 'dxpw_reconcile') return 0
          if (name === 'dxpw_error') return 2000
          if (name === 'dxpw_levels') {
            const bytes = new Uint8Array(levels.buffer.slice(0))
            buffers.set(args[0], bytes)
            return 4
          }
          if (name === 'dxpw_set_default') return 0
          if (name === 'dxpw_set_volume') return 0
          if (name === 'dxpw_set_mute') return 0
          if (name === 'dxpw_set_profile') return 0
          if (name === 'dxpw_set_port') return 0
          return 0
        },
      }),
    },
  }
  const readMemory = async (ptr, length) => {
    if (ptr === 1000) return snapshot_text.slice(0, length)
    if (ptr === 2000) return errors.slice(0, length)
    const block = buffers.get(ptr)
    return block === undefined ? new Uint8Array(length) : block.slice(0, length)
  }
  return { shim, readMemory }
}

function snapshots_of(snapshot) {
  return encoder.encode(typeof snapshot === 'string' ? snapshot : JSON.stringify(snapshot))
}

test('the dxpw fallback polls snapshots, reads levels and maps actions', async () => {
  const snapshot = { sink: 'speaker', source: 'mic', devices: [], nodes: [] }
  const { shim, readMemory } = pipewire_shim(snapshot)
  const backend = await create_native_backend({ shim, readMemory })
  assert.equal(backend.name, 'pipewire')
  assert.deepEqual(await backend.poll(), snapshot)
  assert.deepEqual(await backend.readLevels(), { sink: [0.25, 0.5], source: [0.75, 1] })
  assert.equal(await backend.reconcile(), null)
  assert.equal(await backend.set_default('speaker', false), null)
  assert.equal(await backend.set_volume(63, 0.5), null)
  assert.equal(await backend.set_mute(63, true), null)
  assert.equal(await backend.set_profile(10, 2), null)
  assert.equal(await backend.set_port(10, 3), null)
  const names = shim.calls.map((entry) => entry[0])
  assert.ok(names.includes('dxpw_set_volume'))
  assert.deepEqual(shim.calls.find((entry) => entry[0] === 'dxpw_set_volume'), ['dxpw_set_volume', 63, 500])
  assert.deepEqual(shim.calls.find((entry) => entry[0] === 'dxpw_set_default'), ['dxpw_set_default', 'speaker', 0])
  assert.equal(await backend.close(), null)
  assert.equal(shim.closed, true)
})

test('a failing dxpw snapshot returns an Error value carrying dxpw_error text', async () => {
  const { shim, readMemory } = pipewire_shim({}, { snapshot_rc: -1, error: 'no pipewire socket' })
  const backend = await create_native_backend({ shim, readMemory })
  const failed = await backend.poll()
  assert.ok(failed instanceof Error)
  assert.ok(failed.message.includes('no pipewire socket'))
  assert.equal(await backend.readLevels(), null)
})

test('the tray selector falls back to the working pipewire backend when the service socket is absent', async () => {
  const snapshot = { sink: 'host-sink', source: 'host-mic', devices: [], nodes: [] }
  const { shim, readMemory } = pipewire_shim(snapshot)
  const backend = await create_audio_backend({
    env: { DOMINUX_RUNTIME_DIR: '/run/dominux/session' },
    exists: async () => false,
    pipewire_options: { shim, readMemory },
  })
  assert.equal(backend.name, 'pipewire')
  assert.deepEqual(await backend.poll(), snapshot)
  const selected = await select_backend({
    env: { DOMINUX_RUNTIME_DIR: '/run/dominux/session' },
    exists: async () => {
      throw new Error('stat failed')
    },
  })
  assert.deepEqual(selected, { name: 'pipewire', socket: '' })
})

test('a missing dxpw symbol propagates as a rejected backend factory', async () => {
  const shim = {
    lib: {
      symbol: async (name) => {
        if (name === 'dxpw_set_port') throw new Error('missing dxpw_set_port')
        return { call: async () => 0 }
      },
    },
  }
  const backend = await create_native_backend({ shim, readMemory: async () => new Uint8Array(0) }).catch((error) =>
    error
  )
  assert.ok(backend instanceof Error)
  assert.ok(backend.message.includes('dxpw_set_port'))
})

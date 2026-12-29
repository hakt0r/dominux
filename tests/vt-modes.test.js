// vt-modes — explicit VT/vtMode behavior: none and seat never consult the
// global active VT, and explicit handover VTs skip OPENQRY/ACTIVATE.

import { assert, test } from 'test:runner'
import { IOCTL, KD, open_vt } from '../src/backend/vt.js'

const memory_shim = () => {
  const memory = new Map()
  const pointer_requests = []
  let next = 0x1000
  const alloc = async (size) => {
    const ptr = next
    next += 0x1000
    memory.set(ptr, new Uint8Array(Math.max(size, 8)))
    return ptr
  }
  const free = async (ptr) => (memory.delete(ptr), 0)
  const read_bytes = async (ptr, len) => {
    const bytes = new Uint8Array(len)
    const slot = memory.get(ptr)
    if (slot) bytes.set(slot.subarray(0, Math.min(len, slot.length)))
    return bytes
  }
  const write_bytes = async (ptr, bytes) => {
    const slot = memory.get(ptr)
    if (slot) slot.set(bytes.subarray(0, slot.length))
  }
  const ioctl = async (fd, request, ptr) => {
    pointer_requests.push(request)
    if (request === IOCTL.VT_GETSTATE) {
      const slot = memory.get(ptr)
      if (slot) {
        const stat = new Uint8Array(6)
        new DataView(stat.buffer).setUint16(0, 1, true)
        slot.set(stat)
      }
    }
    return 0
  }
  return { pointer_requests, alloc, free, read_bytes, write_bytes, ioctl, open: async () => -1, close: async () => 0 }
}

await test('vtMode none and seat do not consult the global active VT', async () => {
  const drops = []
  const drop_master = async () => drops.push('drop')
  const reader = async () => {
    throw new Error('active VT must not be read')
  }
  const none = await open_vt({ vtMode: 'none', drm_fd: 7, drop_master, read_active_vt: reader })
  assert.equal(none.active(), true)
  assert.equal(await none.tick(), true)
  assert.equal(none.wait_ms(), 0)
  await none.stop()
  assert.deepEqual(drops, [])

  const seat = await open_vt({ vtMode: 'seat', drm_fd: 7, drop_master, read_active_vt: reader })
  assert.equal(seat.active(), true)
  assert.equal(await seat.tick(), true)
  assert.equal(seat.wait_ms(), 0)
  await seat.stop()
  assert.deepEqual(drops, ['drop'], 'a separate card drops master on stop')

  const leased = await open_vt({ vtMode: 'seat', lease: true, drm_fd: 9, drop_master, read_active_vt: reader })
  await leased.stop()
  assert.deepEqual(drops, ['drop'], 'a leased card never touches DRM master')
})

await test('handover explicit VT skips VT_OPENQRY and VT_ACTIVATE when activation is off', async () => {
  const shim = memory_shim()
  const scalar = []
  const opened_paths = []
  const fake_ioctl = async (fd, request, value) => {
    scalar.push([fd, request, value])
    return 0
  }
  const control = await open_vt({
    shim,
    drm_fd: 7,
    vt: 5,
    vtMode: 'handover',
    activate: false,
    signals: null,
    ioctl: fake_ioctl,
    open_console: async (paths) => {
      opened_paths.push(...paths)
      return { fd: 9, path: '/dev/tty5', active: 1 }
    },
    set_master: async () => null,
    drop_master: async () => null,
    log: () => null,
  })
  assert.equal(opened_paths[0], '/dev/tty5')
  assert.ok(scalar.some(([, request, value]) => request === IOCTL.KDSETMODE && value === KD.GRAPHICS))
  assert.equal(scalar.some(([, request]) => request === IOCTL.VT_ACTIVATE), false)
  assert.equal(scalar.some(([, request]) => request === IOCTL.VT_OPENQRY), false)
  assert.equal(shim.pointer_requests.includes(IOCTL.VT_OPENQRY), false)
  assert.equal(shim.pointer_requests.includes(IOCTL.VT_ACTIVATE), false)
  assert.equal(control.active(), true)
})

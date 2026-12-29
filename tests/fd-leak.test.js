// fd-leak — descriptor ownership across DRI3, MIT-SHM, teardown and async replies.

import { assert, test } from 'test:runner'
import { DRI3 } from 'rt:x11/server/protocol/dri3.js'
import { MIT_SHM } from 'rt:x11/server/protocol/mitshm.js'
import { ERROR } from 'rt:x11/server/protocol/opcodes.js'
import { make_ctx } from 'rt:x11/server/ctx.js'
import { flush_pending_fds } from '../../../js/rt/x11/server/fds.js'
import { free_resource } from 'rt:x11/server/resources.js'
import { create_state } from '../src/server/state.js'
import { install_extensions } from '../src/server/extensions.js'
import { create_client, receive, take_output } from '../src/server/connection.js'
import { request, setup_request, u16, u32 } from './wire.js'

const PAGE = 4096
const tick = () => new Promise((resolve) => setTimeout(resolve, 20))

const fake_shim = (overrides = {}) => {
  const closed = []
  const unmapped = []
  return {
    closed,
    unmapped,
    close: async (fd) => {
      closed.push(fd)
      return 0
    },
    mmap: async () => 0x5000,
    munmap: async (pointer, size) => {
      unmapped.push([pointer, size])
      return 0
    },
    fd_size: async () => 0,
    memfd_create: async () => 700,
    open: async () => 701,
    dup: async (fd) => fd + 1,
    open_card: async () => 800,
    alloc: async () => 600,
    free: async () => 0,
    poll: async () => 1,
    write_bytes: async () => {},
    read_bytes: async (pointer, length) => new Uint8Array(length),
    ptr_offset: async (pointer) => pointer,
    ...overrides,
  }
}

const open = ({
  dri3_load = () => Promise.resolve(null),
  shm_load = () => Promise.resolve(null),
} = {}) => {
  const state = create_state({ width: 64, height: 64, config: { noauth: true } })
  state.backend = { headless: true, display: { poll_fds: [] } }
  state.hooks.ext.dri3 = { load_shim: dri3_load, read_gpu: () => Promise.resolve(null), free_gpu: () => null }
  state.hooks.ext.shm = { load: shm_load }
  install_extensions(state)
  const client = create_client(state, 0, 'test')
  receive(state, client, setup_request())
  take_output(client)
  return { state, client }
}

const major = (state, name) => state.byName.get(name).major
const packet = (state, name, minor, body = []) => request(major(state, name), minor, body)

const deliver = async (state, client, frame, fds = []) => {
  receive(state, client, frame, fds)
  await tick()
  return take_output(client)
}

const is_error = (output, code) => {
  assert.ok(output !== null, 'expected an error packet')
  assert.equal(output.bytes[0], 0, 'packet type is Error')
  assert.equal(output.bytes[1], code, `error code ${code}`)
  return output
}

const drawable_body = (state, client, id, width = 2, height = 2) => {
  state.resources.set(id, { type: 'pixmap', id, owner: client.id, width, height, depth: 24 })
  return id
}

const pixmap_body = (pixmap, drawable, size, width, height, stride) => [
  ...u32(pixmap),
  ...u32(drawable),
  ...u32(size),
  ...u16(width),
  ...u16(height),
  ...u16(stride),
  24,
  32,
]

const fence_body = (drawable, fence) => [...u32(drawable), ...u32(fence), 0, 0, 0, 0]

const pixmap_from_buffers_body = (pixmap, drawable, count, modifier = 0n) => [
  ...u32(pixmap),
  ...u32(drawable),
  count,
  0,
  0,
  0,
  ...u16(2),
  ...u16(2),
  ...u32(8),
  ...u32(0),
  ...u32(0),
  ...u32(0),
  ...u32(0),
  ...u32(0),
  ...u32(0),
  ...u32(0),
  24,
  32,
  0,
  0,
  ...u32(Number(modifier & 0xffffffffn)),
  ...u32(Number((modifier >> 32n) & 0xffffffffn)),
]

const attach_fd_body = (shmseg) => [...u32(shmseg), 0, 0, 0, 0]
const create_segment_body = (shmseg, size) => [...u32(shmseg), ...u32(size), 0, 0, 0, 0]

await test('reply_fd closes a descriptor when the client is already closed', async () => {
  const shim = fake_shim()
  const { state, client } = open({
    dri3_load: () => Promise.resolve(shim),
    shm_load: () => Promise.resolve(shim),
  })
  client.closed = true
  const ctx = make_ctx(state, client, { seq: 1, opcode: 1, data: 0 }, null)
  assert.equal(ctx.reply_fd(1, 77, () => {}), null)
  await tick()
  assert.deepEqual(shim.closed, [77], 'the refused descriptor is closed')
  assert.equal(client.out.length, 0, 'no reply is queued')
  assert.equal(client.outFds.length, 0, 'no descriptor is queued')
})

await test('DRI3 Open closes the render-node fd when the client disconnects before the reply', async () => {
  const gate = Promise.withResolvers()
  let called = false
  const shim = fake_shim({
    open_card: () => {
      called = true
      return gate.promise
    },
  })
  const { state, client } = open({
    dri3_load: () => Promise.resolve(shim),
    shm_load: () => Promise.resolve(shim),
  })
  receive(state, client, packet(state, 'DRI3', DRI3.Open, [...u32(state.screen.root), ...u32(0)]))
  await tick()
  assert.equal(called, true, 'the render-node request is in flight')
  client.closed = true
  gate.resolve(800)
  await tick()
  assert.deepEqual(shim.closed, [800], 'the late render-node fd is closed')
  assert.equal(client.outFds.length, 0, 'nothing is queued on a closed client')
})

await test('DRI3 BufferFromPixmap closes the reopened fd when the client disconnects before the reply', async () => {
  const gate = Promise.withResolvers()
  let called = false
  const shim = fake_shim({
    dup: (fd) => {
      called = true
      return gate.promise
    },
  })
  const { state, client } = open({
    dri3_load: () => Promise.resolve(shim),
    shm_load: () => Promise.resolve(shim),
  })
  const id = client.base | 0x100
  state.resources.set(id, { type: 'pixmap', id, owner: client.id, width: 2, height: 2, depth: 24, fd: 300, stride: 8 })
  receive(state, client, packet(state, 'DRI3', DRI3.BufferFromPixmap, u32(id)))
  await tick()
  assert.equal(called, true, 'the duplicate request is in flight')
  client.closed = true
  gate.resolve(301)
  await tick()
  assert.deepEqual(shim.closed, [301], 'the late duplicate fd is closed')
  assert.equal(client.outFds.length, 0, 'nothing is queued on a closed client')
})

await test('DRI3 releases an imported pixmap fd when fd_size disagrees with the requested size', async () => {
  const shim = fake_shim({ fd_size: async () => 4096 })
  const { state, client } = open({
    dri3_load: () => Promise.resolve(shim),
    shm_load: () => Promise.resolve(shim),
  })
  const drawable = drawable_body(state, client, client.base | 0x110)
  const pixmap = client.base | 0x111
  const output = await deliver(
    state,
    client,
    packet(state, 'DRI3', DRI3.PixmapFromBuffer, pixmap_body(pixmap, drawable, 16, 2, 2, 8)),
    [42],
  )
  assert.equal(output, null)
  assert.ok(state.resources.has(pixmap), 'the pixmap is imported')
  free_resource(state, pixmap)
  await tick()
  assert.deepEqual(shim.closed, [42], 'the owned descriptor closes despite the size mismatch')
})

await test('DRI3 PixmapFromBuffers rejects a multi-plane count and closes every fd', async () => {
  const shim = fake_shim()
  const { state, client } = open({
    dri3_load: () => Promise.resolve(shim),
    shm_load: () => Promise.resolve(shim),
  })
  const drawable = drawable_body(state, client, client.base | 0x140)
  const pixmap = client.base | 0x141
  const body = pixmap_from_buffers_body(pixmap, drawable, 2)
  const output = await deliver(state, client, packet(state, 'DRI3', DRI3.PixmapFromBuffers, body), [44, 45])
  is_error(output, ERROR.Value)
  assert.equal(state.resources.has(pixmap), false, 'no pixmap is imported')
  await tick()
  assert.deepEqual(shim.closed, [44, 45], 'every descriptor is closed')
})

await test('DRI3 releases an imported pixmap fd through the shared shim when the DRI3 loader is null', async () => {
  const shim = fake_shim()
  const { state, client } = open({
    dri3_load: () => Promise.resolve(null),
    shm_load: () => Promise.resolve(shim),
  })
  const drawable = drawable_body(state, client, client.base | 0x120)
  const pixmap = client.base | 0x121
  await deliver(
    state,
    client,
    packet(state, 'DRI3', DRI3.PixmapFromBuffer, pixmap_body(pixmap, drawable, 16, 2, 2, 8)),
    [43],
  )
  free_resource(state, pixmap)
  await tick()
  assert.deepEqual(shim.closed, [43], 'the close still reaches a shim')
})

await test('FenceFromFD closes the fd and mapping when the fence is released before mmap finishes', async () => {
  const gate = Promise.withResolvers()
  let mapped = false
  const shim = fake_shim({
    mmap: () => {
      mapped = true
      return gate.promise
    },
  })
  const { state, client } = open({
    dri3_load: () => Promise.resolve(shim),
    shm_load: () => Promise.resolve(shim),
  })
  const drawable = drawable_body(state, client, client.base | 0x130)
  const fence = client.base | 0x131
  receive(state, client, packet(state, 'DRI3', DRI3.FenceFromFD, fence_body(drawable, fence)), [55])
  await tick()
  assert.equal(mapped, true, 'the fence mmap is in flight')
  free_resource(state, fence)
  gate.resolve(0x7000)
  await tick()
  assert.deepEqual(shim.unmapped, [[0x7000, PAGE]], 'the late mapping is unmapped')
  assert.deepEqual(shim.closed, [55], 'the late mapping descriptor is closed')
})

await test('FenceFromFD queues the fd when no shim is available and closes it once one appears', async () => {
  const shim = fake_shim()
  const { state, client } = open()
  const drawable = drawable_body(state, client, client.base | 0x140)
  const fence = client.base | 0x141
  receive(state, client, packet(state, 'DRI3', DRI3.FenceFromFD, fence_body(drawable, fence)), [56])
  await tick()
  assert.deepEqual(state.pendingFdCloses, [56], 'the unmapped fd is queued for closing')
  assert.deepEqual(shim.closed, [], 'nothing could close without a shim')
  state.hooks.ext.dri3.load_shim = () => Promise.resolve(shim)
  await flush_pending_fds(state)
  assert.deepEqual(shim.closed, [56], 'the queued descriptor closes when the shim resolves')
})

await test('FDFromFence closes the exported fd when the client disconnects before the reply', async () => {
  const gate = Promise.withResolvers()
  let called = false
  const shim = fake_shim({
    dup: () => {
      called = true
      return gate.promise
    },
  })
  const { state, client } = open({
    dri3_load: () => Promise.resolve(shim),
    shm_load: () => Promise.resolve(shim),
  })
  const drawable = drawable_body(state, client, client.base | 0x150)
  const fence = client.base | 0x151
  state.resources.set(fence, {
    type: 'fence',
    id: fence,
    owner: client.id,
    drawable,
    triggered: true,
    shim,
    fd: 400,
    pointer: 0x8000,
  })
  receive(state, client, packet(state, 'DRI3', DRI3.FDFromFence, [...u32(drawable), ...u32(fence)]))
  await tick()
  assert.equal(called, true, 'the fence dup is in flight')
  client.closed = true
  gate.resolve(401)
  await tick()
  assert.deepEqual(shim.closed, [401], 'the late exported fd is closed')
  assert.equal(client.outFds.length, 0, 'nothing is queued on a closed client')
})

await test('AttachFd closes the claimed fd on a foreign shmseg id', async () => {
  const shim = fake_shim()
  const { state, client } = open({
    shm_load: () => Promise.resolve(shim),
    dri3_load: () => Promise.resolve(shim),
  })
  const output = await deliver(state, client, packet(state, 'MIT-SHM', MIT_SHM.AttachFd, attach_fd_body(0x400000)), [
    61,
  ])
  is_error(output, ERROR.Value)
  assert.deepEqual(shim.closed, [61], 'the rejected descriptor closes')
})

await test('AttachFd closes the claimed fd when the shmseg already exists', async () => {
  const shim = fake_shim()
  const { state, client } = open({
    shm_load: () => Promise.resolve(shim),
    dri3_load: () => Promise.resolve(shim),
  })
  const shmseg = client.base | 0x160
  state.resources.set(shmseg, {
    type: 'segment',
    id: shmseg,
    owner: client.id,
    readOnly: false,
    mapping: { kind: 'mmap', shmid: 0, size: 0, pointer: null, attaches: 1, refs: 0, errorSent: false },
    release: () => null,
  })
  const output = await deliver(state, client, packet(state, 'MIT-SHM', MIT_SHM.AttachFd, attach_fd_body(shmseg)), [62])
  is_error(output, ERROR.Access)
  assert.deepEqual(shim.closed, [62], 'the rejected descriptor closes')
})

await test('AttachFd closes the claimed fd and requeues surplus descriptors', async () => {
  const shim = fake_shim()
  const { state, client } = open({
    shm_load: () => Promise.resolve(shim),
    dri3_load: () => Promise.resolve(shim),
  })
  const output = await deliver(state, client, packet(state, 'MIT-SHM', MIT_SHM.AttachFd, attach_fd_body(0x400000)), [
    63,
    64,
  ])
  is_error(output, ERROR.Value)
  assert.deepEqual(shim.closed, [63], 'only the claimed descriptor closes')
  assert.deepEqual(client.fds, [64], 'the surplus stays for the next fd-bearing request')
})

await test('AttachFd queues the claimed fd when no shim is available', async () => {
  const shim = fake_shim()
  const { state, client } = open()
  const shmseg = client.base | 0x170
  receive(state, client, packet(state, 'MIT-SHM', MIT_SHM.AttachFd, attach_fd_body(shmseg)), [65])
  await tick()
  assert.deepEqual(state.pendingFdCloses, [65], 'the fstat-less fd is queued for closing')
  assert.deepEqual(shim.closed, [], 'nothing could close without a shim')
  state.hooks.ext.shm.load = () => Promise.resolve(shim)
  await flush_pending_fds(state)
  assert.deepEqual(shim.closed, [65], 'the queued descriptor closes when the shim resolves')
})

await test('CreateSegment closes both server descriptors when the client disconnects before the reply', async () => {
  const gate = Promise.withResolvers()
  let opened = false
  const shim = fake_shim({
    memfd_create: async () => 70,
    open: () => {
      opened = true
      return gate.promise
    },
  })
  const { state, client } = open({
    shm_load: () => Promise.resolve(shim),
    dri3_load: () => Promise.resolve(shim),
  })
  const shmseg = client.base | 0x180
  receive(state, client, packet(state, 'MIT-SHM', MIT_SHM.CreateSegment, create_segment_body(shmseg, 8192)))
  await tick()
  assert.equal(opened, true, 'the segment creation is in flight')
  client.closed = true
  gate.resolve(71)
  await tick()
  assert.deepEqual([...shim.closed].sort((a, b) => a - b), [70, 71], 'both descriptors close')
  assert.equal(state.resources.has(shmseg), false, 'no segment is left on a closed client')
  assert.equal(client.outFds.length, 0, 'no reply fd is queued')
})

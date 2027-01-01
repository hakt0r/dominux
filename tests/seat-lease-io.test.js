// seat-lease-io — KMS lease struct/ioctl encoding, the leased-card open path
// and the root DM broker's JSON+SCM_RIGHTS protocol.

import { assert, test } from 'test:runner'
import { mkdir, remove } from 'rt:io'
import {
  acquire_lease,
  CREATE_LEASE,
  create_lease,
  decode_create_lease,
  decode_get_lease,
  decode_revoke_lease,
  encode_create_lease,
  encode_get_lease,
  encode_revoke_lease,
  GET_LEASE,
  get_lease,
  lease_card_config,
  LEASE_FLAG_CLOEXEC,
  LEASE_IOCTL,
  lease_object_ids,
  lease_objects_for_card,
  lease_status,
  open_lease_card,
  release_lease_request,
  request_lease,
  REVOKE_LEASE,
  revoke_lease,
} from '../src/backend/lease.js'
import { load_shim } from '../src/backend/shim.js'
import { IOCTL } from '../src/backend/drm_common.js'
import {
  decode_lease_frame,
  encode_lease_frame,
  LEASE_FD_TOKEN,
  lease_request,
  ok_reply,
  release_request,
  revoke_request,
  status_request,
} from '../src/seat/leases.js'
import { create_lease_broker, start_lease_broker } from '../tools/dm/seatd.js'

const objects = { crtcs: [41], connectors: [11], planes: [1001, 2001] }

const make_lease_shim = () => {
  const memory = new Map()
  const pointers = new Map()
  const requests = []
  let next = 0x1000
  let create_response = { leaseId: 7, fd: 55 }
  let get_ids = [41, 11, 1001, 2001]
  let fail = false
  const alloc = async (size) => {
    const ptr = next
    next += 0x1000
    memory.set(ptr, new Uint8Array(Math.max(size, 16)))
    return ptr
  }
  const free = async (ptr) => (memory.delete(ptr), 0)
  const read_bytes = async (ptr, len) => {
    const out = new Uint8Array(len)
    const slot = memory.get(ptr)
    if (slot) out.set(slot.subarray(0, Math.min(len, slot.length)))
    return out
  }
  const write_bytes = async (ptr, bytes) => {
    const slot = memory.get(ptr)
    if (slot) slot.set(bytes.subarray(0, slot.length))
  }
  const poke_ptr = async (base, offset, value) => {
    pointers.set(`${base}:${offset}`, value)
    return 0
  }
  const ioctl = async (fd, request, ptr) => {
    const entry = { fd, request }
    requests.push(entry)
    if (fail) return -1
    const slot = memory.get(ptr)
    const view = new DataView(slot.buffer)
    if (request === IOCTL.CREATE_LEASE) {
      const idsPtr = pointers.get(`${ptr}:${CREATE_LEASE.objectIds}`)
      const count = view.getUint32(CREATE_LEASE.objectCount, true)
      const ids = []
      const idSlot = memory.get(idsPtr)
      const idView = new DataView(idSlot.buffer)
      for (let index = 0; index < count; index += 1) ids.push(idView.getUint32(index * 4, true))
      entry.objectIds = ids
      entry.flags = view.getUint32(CREATE_LEASE.flags, true)
      view.setUint32(CREATE_LEASE.lesseeId, create_response.leaseId, true)
      view.setInt32(CREATE_LEASE.fd, create_response.fd, true)
      return 0
    }
    if (request === IOCTL.GET_LEASE) {
      const count = view.getUint32(GET_LEASE.countObjects, true)
      if (count > 0) {
        const idsPtr = pointers.get(`${ptr}:${GET_LEASE.objectsPtr}`)
        const outSlot = memory.get(idsPtr)
        const outView = new DataView(outSlot.buffer)
        const written = Math.min(count, get_ids.length)
        for (let index = 0; index < written; index += 1) outView.setUint32(index * 4, get_ids[index], true)
      }
      view.setUint32(GET_LEASE.countObjects, get_ids.length, true)
      return 0
    }
    if (request === IOCTL.REVOKE_LEASE) {
      entry.lesseeId = view.getUint32(REVOKE_LEASE.lesseeId, true)
      return 0
    }
    return 0
  }
  return {
    alloc,
    free,
    read_bytes,
    write_bytes,
    poke_ptr,
    ioctl,
    errno: () => 22,
    strerror: async () => 'Invalid argument',
    requests,
    set_create: (value) => {
      create_response = value
    },
    set_ids: (ids) => {
      get_ids = ids
    },
    set_fail: (value) => {
      fail = value
    },
  }
}

await test('lease ioctl numbers and struct layouts match the kernel UAPI', () => {
  assert.equal(IOCTL.CREATE_LEASE, 0xc01864c6)
  assert.equal(IOCTL.GET_LEASE, 0xc01064c8)
  assert.equal(IOCTL.REVOKE_LEASE, 0xc00464c9)
  assert.equal(IOCTL.LIST_LESSEES, 0xc01064c7)
  assert.equal(LEASE_IOCTL.CREATE, IOCTL.CREATE_LEASE)
  assert.equal(CREATE_LEASE.size, 24)
  assert.equal(CREATE_LEASE.objectIds, 0)
  assert.equal(CREATE_LEASE.objectCount, 8)
  assert.equal(CREATE_LEASE.flags, 12)
  assert.equal(CREATE_LEASE.lesseeId, 16)
  assert.equal(CREATE_LEASE.fd, 20)
  assert.equal(GET_LEASE.size, 16)
  assert.equal(REVOKE_LEASE.size, 4)
})

await test('create lease structs encode and decode fields; object ids flatten in order', () => {
  const ids = lease_object_ids(objects)
  assert.ok(ids.ok)
  assert.deepEqual(ids.ids, [41, 11, 1001, 2001])
  assert.equal(lease_object_ids({ crtcs: [], connectors: [1] }).ok, false)

  const bytes = encode_create_lease({ objectCount: 4, flags: LEASE_FLAG_CLOEXEC })
  assert.equal(bytes.length, CREATE_LEASE.size)
  const decoded = decode_create_lease(bytes)
  assert.equal(decoded.objectCount, 4)
  assert.equal(decoded.flags, LEASE_FLAG_CLOEXEC)
  assert.equal(decoded.objectIds, 0n)
  assert.equal(decode_get_lease(encode_get_lease({ count: 3, objectsPtr: 0x1000n })).countObjects, 3)
  assert.equal(decode_revoke_lease(encode_revoke_lease(9)), 9)
})

await test('create, get and revoke lease drive the KMS ioctls through the shim', async () => {
  const shim = make_lease_shim()
  const created = await create_lease(3, objects, { shim })
  assert.ok(!(created instanceof Error), created?.message)
  assert.equal(created.ok, true)
  assert.equal(created.leaseId, 7)
  assert.equal(created.fd, 55)
  assert.equal(shim.requests[0].request, IOCTL.CREATE_LEASE)
  assert.deepEqual(shim.requests[0].objectIds, [41, 11, 1001, 2001])
  assert.equal(shim.requests[0].flags, LEASE_FLAG_CLOEXEC)

  const got = await get_lease(55, { shim })
  assert.ok(!(got instanceof Error), got?.message)
  assert.deepEqual(got.objectIds, [41, 11, 1001, 2001])
  assert.equal(shim.requests.filter((entry) => entry.request === IOCTL.GET_LEASE).length, 2)

  const revoked = await revoke_lease(3, 7, { shim })
  assert.ok(!(revoked instanceof Error), revoked?.message)
  assert.equal(revoked.ok, true)
  assert.equal(shim.requests.at(-1).lesseeId, 7)

  shim.set_fail(true)
  const failed = await create_lease(3, objects, { shim })
  assert.ok(failed instanceof Error)
  assert.match(failed.message, /Invalid argument/)
})

await test('a seat lease request derives its connector, CRTC and plane object set', async () => {
  const card = {
    type: 'card',
    path: '/dev/dri/card0',
    drm: {
      fd: 12,
      resources: { crtcs: [40, 41], connectors: [10, 11] },
      connectors: [
        { id: 10, name: 'DP-1', connected: true, crtcId: 0, encoder: { possibleCrtcs: 0b01 } },
        { id: 11, name: 'HDMI-A-1', connected: true, crtcId: 0, encoder: { possibleCrtcs: 0b10 } },
        { id: 12, name: 'DP-2', connected: true, crtcId: 0, encoder: { possibleCrtcs: 0b01 } },
      ],
    },
  }
  const planned = lease_objects_for_card(card, { outputs: ['DP-1', 'HDMI-A-1'] }, { planes: [1001, 1001, 2001] })
  assert.ok(planned.ok, planned.message)
  assert.deepEqual(planned.objects, { crtcs: [40, 41], connectors: [10, 11], planes: [1001, 2001] })
  assert.ok(lease_objects_for_card(card, { outputs: ['NOPE'] }) instanceof Error)

  const closed = []
  const asked = []
  const acquired = await acquire_lease({ seat: 'seat1', card: '/dev/dri/card0', outputs: ['DP-1'] }, {
    shim: {
      close: async (fd) => {
        closed.push(fd)
        return 0
      },
    },
    open: async (path) => ({
      ...card,
      path,
      drm: {
        ...card.drm,
        connectors: [card.drm.connectors[0]],
      },
    }),
    find_planes: false,
    request: async (request) => {
      asked.push(request)
      return { ok: true, leaseId: 7, fd: 55 }
    },
  })
  assert.ok(!(acquired instanceof Error), acquired?.message)
  assert.equal(acquired.leaseId, 7)
  assert.equal(acquired.fd, 55)
  assert.equal(acquired.path, '/dev/dri/card0')
  assert.deepEqual(acquired.objects, { crtcs: [40], connectors: [10], planes: [] })
  assert.deepEqual(closed, [12], 'the non-master probe card fd is closed')
  assert.equal(asked[0].seat, 'seat1')
  assert.equal(asked[0].card, '/dev/dri/card0')
  assert.equal(asked[0].socket, '/run/dominux/seatd.sock')
})

await test('a leased card opens the supplied fd without another card open or master', async () => {
  const config = { cards: ['/dev/dri/card1'], leaseFd: 42 }
  assert.deepEqual(lease_card_config(config), { fd: 42, path: '/dev/dri/card1', index: 1 })
  assert.equal(lease_card_config({}), null)
  const calls = []
  const opened = await open_lease_card(config, async (path, options) => {
    calls.push([path, options])
    return { fd: options.fd, card: path, resources: { crtcs: [], connectors: [] }, connectors: [] }
  })
  assert.ok(!(opened instanceof Error), opened?.message)
  assert.deepEqual(calls, [['/dev/dri/card1', { fd: 42, lease: true }]])
  assert.equal(opened.leased, true)
  assert.equal(opened.leaseFd, 42)
  assert.equal(opened.index, 1)
  assert.equal(opened.drm.leased, true)
})

const seat_config = () => ({
  seats: {
    seat1: { cards: [{ path: '/dev/dri/card0', connectors: ['DP-1'], shared: true }], lease: true },
    seat2: { cards: [{ path: '/dev/dri/card0', connectors: ['HDMI-A-1'], shared: true }], lease: true },
  },
})

await test('the lease broker validates objects, leases, releases and revokes', async () => {
  const revoked = []
  const broker = create_lease_broker({
    seats: seat_config(),
    now: () => 1000,
    create_lease: async (card, asked) => ({ leaseId: 7, fd: 99, card, asked }),
    revoke_lease: async (lease) => {
      revoked.push(lease.leaseId)
      return { ok: true }
    },
  })
  const leased = await broker.handle(lease_request({ seat: 'seat1', card: '/dev/dri/card0', objects }))
  assert.ok(leased.ok)
  assert.deepEqual(leased.reply, ok_reply(7))
  assert.equal(leased.fd, 99)
  assert.deepEqual(broker.leases(), [{ leaseId: 7, seat: 'seat1', card: '/dev/dri/card0', objects, createdAt: 1000 }])

  const status = await broker.handle(status_request())
  assert.equal(status.reply.leases.length, 1)

  const busy = await broker.handle(lease_request({ seat: 'seat2', card: '/dev/dri/card0', objects }))
  assert.equal(busy.reply.ok, false)
  assert.equal(busy.reply.error, 'busy')

  const unknown = await broker.handle(lease_request({ seat: 'seat9', card: '/dev/dri/card0', objects }))
  assert.equal(unknown.reply.ok, false)
  assert.equal(unknown.reply.error, 'forbidden')

  const wrong_card = await broker.handle(lease_request({ seat: 'seat1', card: '/dev/dri/card9', objects }))
  assert.equal(wrong_card.reply.ok, false)

  const released = await broker.handle(release_request(7))
  assert.equal(released.reply.ok, true)
  assert.deepEqual(broker.leases(), [])
  assert.equal((await broker.handle(release_request(7))).reply.ok, false)

  const again = await broker.handle(lease_request({ seat: 'seat1', card: '/dev/dri/card0', objects }))
  assert.equal(again.reply.ok, true)
  const revoked_result = await broker.handle(revoke_request(7))
  assert.equal(revoked_result.reply.ok, true)
  assert.deepEqual(revoked, [7])
  assert.deepEqual(broker.leases(), [])

  const frame = encode_lease_frame(ok_reply(7), [99])
  assert.ok(frame.ok)
  const decoded = decode_lease_frame(frame.bytes, frame.fds)
  assert.ok(decoded.ok)
  assert.deepEqual(decoded.fds, [99])
})

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

await test('the hosted broker speaks JSON plus SCM_RIGHTS over seatd.sock', async () => {
  const root = `/tmp/dominux-seatd-${Date.now()}-${Math.floor(Math.random() * 1000)}`
  await mkdir(root)
  const shim = await load_shim()
  const memfd = await shim.memfd_create('dominux-lease-test', 8)
  assert.ok(Number.isInteger(memfd) && memfd >= 0)
  const socket = `${root}/seatd.sock`
  const broker = await start_lease_broker({
    socketPath: socket,
    shim,
    seats: seat_config(),
    pollMs: 5,
    create_lease: async () => ({ leaseId: 7, fd: memfd }),
  })
  assert.ok(!(broker instanceof Error), broker?.message)
  try {
    const requested = await request_lease({ socket, seat: 'seat1', card: '/dev/dri/card0', objects, timeoutMs: 2000 })
    assert.ok(!(requested instanceof Error), requested?.message)
    assert.equal(requested.ok, true)
    assert.equal(requested.leaseId, 7)
    assert.ok(Number.isInteger(requested.fd) && requested.fd >= 0, 'the lease fd arrived over SCM_RIGHTS')
    assert.equal(await shim.fd_size(requested.fd), 8)
    await shim.close(requested.fd)
    const asked = await lease_status({ socket, timeoutMs: 2000 })
    assert.ok(!(asked instanceof Error), asked?.message)
    assert.equal(asked.leases.length, 1)
    assert.equal(asked.leases[0].seat, 'seat1')
    const released = await release_lease_request(7, { socket, timeoutMs: 2000 })
    assert.ok(!(released instanceof Error), released?.message)
    assert.equal(released.ok, true)
    const after = await lease_status({ socket, timeoutMs: 2000 })
    assert.equal(after.leases.length, 0)
  } finally {
    await broker.stop()
    await wait(10)
    await remove(root, { recursive: true })
  }
})

const lease_encoder = new TextEncoder()
const fake_lease_socket = () => {
  const sent = []
  const recv = []
  const closed_fds = []
  const report = []
  const incoming = []
  let closes = 0
  const sock = {
    sendmsg: async (bytes, fds, settings) => {
      sent.push({ bytes: Uint8Array.from(bytes), fds, settings })
      return bytes.length
    },
    recvmsg: async (settings) => {
      recv.push(settings)
      if (incoming.length === 0) return null
      const next = incoming.shift()
      if (next instanceof Error) throw next
      return next
    },
    closeFd: (fd) => closed_fds.push(fd),
    close: async () => {
      closes += 1
      report.push('close')
    },
  }
  return {
    sock,
    sent,
    recv,
    closed_fds,
    report,
    get closes() {
      return closes
    },
    push: (message) => incoming.push(message),
  }
}

await test('lease requests stream a JSON line and receive the lease fd over SCM_RIGHTS', async () => {
  const socket = fake_lease_socket()
  const targets = []
  const adapter = {
    async connect(target) {
      targets.push(target)
      return socket.sock
    },
  }
  socket.push({ data: lease_encoder.encode('{"ok":true,"leaseId":7,'), fds: [55] })
  socket.push({ data: lease_encoder.encode('"fd":-1}\n'), fds: [] })
  const result = await request_lease({
    socket: '/run/dominux/seatd.sock',
    seat: 'seat1',
    card: '/dev/dri/card0',
    objects,
    timeoutMs: 100,
    unix: adapter,
  })
  assert.ok(!(result instanceof Error), result?.message)
  assert.deepEqual(result, { ok: true, leaseId: 7, fd: 55 })
  assert.deepEqual(targets, [{ path: '/run/dominux/seatd.sock' }])
  assert.equal(socket.sent.length, 1)
  assert.deepEqual(JSON.parse(new TextDecoder().decode(socket.sent[0].bytes)), lease_request({
    seat: 'seat1',
    card: '/dev/dri/card0',
    objects,
  }))
  assert.deepEqual(socket.sent[0].fds, [])
  assert.equal(socket.sent[0].settings.timeout > 0, true)
  assert.equal(socket.recv[0].timeout > 0, true)
  assert.equal(socket.closes, 1)
})

await test('lease client maps connect, timeout and EOF failures to Error values', async () => {
  const refused = Object.assign(new Error('No such file or directory (os error 2)'), { name: 'NotFound', code: 'ENOENT' })
  const missing = await request_lease({
    socket: '/missing', seat: 'seat1', card: '/dev/dri/card0', objects, timeoutMs: 50,
    unix: { connect: async () => { throw refused } },
  })
  assert.ok(missing instanceof Error)
  assert.match(missing.message, /ENOENT/)
  assert.equal(missing.code, 'ENOENT')

  const timed_out = fake_lease_socket()
  const timeout = Object.assign(new Error('rt:net unix: timed out'), { name: 'TimeoutError', code: 'ETIMEDOUT' })
  timed_out.push(timeout)
  const timeout_result = await request_lease({
    socket: '/run/dominux/seatd.sock', seat: 'seat1', card: '/dev/dri/card0', objects, timeoutMs: 50,
    unix: { connect: async () => timed_out.sock },
  })
  assert.ok(timeout_result instanceof Error)
  assert.match(timeout_result.message, /request timed out/)
  assert.equal(timed_out.closes, 1)

  const closed = fake_lease_socket()
  const closed_result = await request_lease({
    socket: '/run/dominux/seatd.sock', seat: 'seat1', card: '/dev/dri/card0', objects, timeoutMs: 50,
    unix: { connect: async () => closed.sock },
  })
  assert.ok(closed_result instanceof Error)
  assert.match(closed_result.message, /connection closed/)
  assert.equal(closed.closes, 1)
})

await test('lease replies that fail decode close any passed fd and non-lease replies drop theirs', async () => {
  const invalid = fake_lease_socket()
  invalid.push({ data: lease_encoder.encode('not json\n'), fds: [66] })
  const failed = await request_lease({
    socket: '/run/dominux/seatd.sock', seat: 'seat1', card: '/dev/dri/card0', objects, timeoutMs: 50,
    unix: { connect: async () => invalid.sock },
  })
  assert.ok(failed instanceof Error)
  assert.deepEqual(invalid.closed_fds, [66])
  assert.equal(invalid.closes, 1)

  const released = fake_lease_socket()
  released.push({ data: lease_encoder.encode('{"ok":true,"leaseId":7,"fd":-1}\n'), fds: [77] })
  const dropped = await release_lease_request(7, {
    socket: '/run/dominux/seatd.sock', timeoutMs: 50,
    unix: { connect: async () => released.sock },
  })
  assert.deepEqual(dropped, { ok: true, leaseId: 7, fd: LEASE_FD_TOKEN })
  assert.deepEqual(released.closed_fds, [77])
})

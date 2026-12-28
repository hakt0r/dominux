import { assert, test } from 'test:runner'
import {
  decode_lease_frame,
  encode_lease_frame,
  error_reply,
  lease_fd,
  LEASE_FD_TOKEN,
  lease_request,
  MAX_LEASE_LINE_BYTES,
  ok_reply,
  release_request,
  revoke_request,
  SEATD_SOCKET,
  status_request,
  validate_lease_objects,
  validate_lease_reply,
  validate_lease_request,
} from '../src/seat/leases.js'

const objects = { crtcs: [41], connectors: [11], planes: [1001, 2001] }

await test('lease request validates and normalizes its object set', () => {
  const request = lease_request({ seat: 'seat1', card: '/dev/dri/card0', objects })
  assert.equal(SEATD_SOCKET, '/run/dominux/seatd.sock')
  const checked = validate_lease_request(request)
  assert.ok(checked.ok)
  assert.deepEqual(checked.request, request)
})

await test('lease object sets require crtcs and connectors and reject duplicates', () => {
  assert.equal(validate_lease_objects(objects).ok, true)
  assert.equal(validate_lease_objects({ crtcs: [], connectors: [1] }).ok, false)
  assert.equal(validate_lease_objects({ crtcs: [1], connectors: [] }).ok, false)
  const duplicate = validate_lease_objects({ crtcs: [1, 1], connectors: [2], planes: [3, 3] })
  assert.equal(duplicate.ok, false)
  assert.ok(duplicate.errors.some((error) => error.includes('crtcs repeats 1')))
  assert.ok(duplicate.errors.some((error) => error.includes('planes repeats 3')))
  const bad = validate_lease_objects({ crtcs: [0], connectors: ['x'], planes: 'no' })
  assert.equal(bad.ok, false)
  assert.equal(validate_lease_objects({ crtcs: [1], connectors: [2] }).ok, true)
})

await test('release, revoke and status requests validate', () => {
  assert.deepEqual(validate_lease_request(release_request(7)).request, { op: 'release', leaseId: 7 })
  assert.deepEqual(validate_lease_request(revoke_request(0)).request, { op: 'revoke', leaseId: 0 })
  assert.deepEqual(validate_lease_request(status_request()).request, { op: 'status' })
  assert.equal(validate_lease_request({ op: 'release', leaseId: -1 }).ok, false)
  assert.equal(validate_lease_request({ op: 'make', leaseId: 1 }).ok, false)
  assert.equal(validate_lease_request({ op: 'lease', seat: 'seat1', card: '/dev/sda', objects }).ok, false)
  assert.equal(validate_lease_request({ op: 'lease', seat: 'bad id', card: '/dev/dri/card0', objects }).ok, false)
})

await test('replies validate lease id and fd token shapes', () => {
  const ok = validate_lease_reply(ok_reply(7))
  assert.ok(ok.ok)
  assert.deepEqual(ok.reply, { ok: true, leaseId: 7, fd: LEASE_FD_TOKEN })
  const default_fd = validate_lease_reply({ ok: true, leaseId: 8 })
  assert.equal(default_fd.reply.fd, -1)
  const error = validate_lease_reply(error_reply('no crtc'))
  assert.ok(error.ok)
  assert.deepEqual(error.reply, { ok: false, error: 'error', message: 'no crtc' })
  assert.equal(validate_lease_reply({ ok: true, leaseId: -1 }).ok, false)
  assert.equal(validate_lease_reply({ ok: true, leaseId: 1, fd: -2 }).ok, false)
  assert.equal(validate_lease_reply({ ok: true, fd: 3 }).ok, false)
  assert.equal(validate_lease_reply({ ok: false }).ok, false)
  assert.equal(validate_lease_reply({ ok: 'yes' }).ok, false)
})

await test('encode and decode frame a JSON line with matching fds', () => {
  const encoded = encode_lease_frame(lease_request({ seat: 'seat1', card: '/dev/dri/card0', objects }), [])
  assert.ok(encoded.ok)
  assert.ok(encoded.bytes[encoded.bytes.length - 1] === 0x0a)
  const decoded = decode_lease_frame(encoded.bytes, [])
  assert.ok(decoded.ok)
  assert.deepEqual(decoded.message, lease_request({ seat: 'seat1', card: '/dev/dri/card0', objects }))
  const reply = encode_lease_frame(ok_reply(7, -1), [9])
  assert.ok(reply.ok)
  assert.deepEqual(reply.fds, [9])
  const reply_decoded = decode_lease_frame(reply.bytes, reply.fds)
  assert.ok(reply_decoded.ok)
  assert.deepEqual(reply_decoded.message, { ok: true, leaseId: 7, fd: -1 })
  assert.deepEqual(reply_decoded.fds, [9])
  assert.equal(lease_fd(reply_decoded.message, reply_decoded.fds), 9)
  assert.equal(lease_fd({ ok: true, leaseId: 7, fd: 4 }, []), 4)
  assert.ok(lease_fd({ ok: true, leaseId: 7, fd: -1 }, []) instanceof Error)
})

await test('decode rejects bad JSON, multiple lines and oversize frames', () => {
  assert.equal(decode_lease_frame(new Uint8Array(0)).ok, false)
  assert.equal(decode_lease_frame(new TextEncoder().encode('{bad}\n')).ok, false)
  assert.equal(decode_lease_frame(new TextEncoder().encode('{"op":"status"}\n{"op":"status"}\n')).ok, false)
  assert.equal(decode_lease_frame(new TextEncoder().encode('{"op":"status"} extra\n')).ok, false)
  const big = new Uint8Array(MAX_LEASE_LINE_BYTES + 1).fill(0x20)
  const decoded = decode_lease_frame(big)
  assert.equal(decoded.ok, false)
  assert.ok(decoded.errors[0].includes('exceeds'))
  const too_big = encode_lease_frame(lease_request({ seat: 'seat1', card: '/dev/dri/card0', objects }), [])
  assert.equal(too_big.ok, true)
})

await test('fd lists are bounded and must be non-negative integers', () => {
  const request = lease_request({ seat: 'seat1', card: '/dev/dri/card0', objects })
  assert.equal(encode_lease_frame(request, [1, 2]).ok, false)
  assert.equal(encode_lease_frame(request, [-1]).ok, false)
  assert.equal(encode_lease_frame(request, ['3']).ok, false)
  assert.equal(decode_lease_frame(new TextEncoder().encode('{"op":"status"}\n'), [1, 2]).ok, false)
})

await test('encode rejects large metadata frames', () => {
  const planes = Array.from({ length: 20000 }, (_, index) => index + 1)
  const request = lease_request({
    seat: 'seat1',
    card: '/dev/dri/card0',
    objects: { crtcs: [1], connectors: [1], planes },
  })
  const rejected = encode_lease_frame(request)
  assert.equal(rejected.ok, false)
  assert.ok(rejected.errors[0].includes('exceeds'))
})

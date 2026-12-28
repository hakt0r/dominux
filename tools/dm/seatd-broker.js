import { error_reply, LEASE_FD_TOKEN, ok_reply, validate_lease_request } from '../../src/seat/leases.js'
import { attempt } from '../../src/async.js'
const seat_table = (config) => {
  if (config === null || config === undefined || typeof config !== 'object') return null
  return config.seats !== null && typeof config.seats === 'object' && !Array.isArray(config.seats)
    ? config.seats
    : config
}
const card_of_seat = (config, seatId, card) => {
  const table = seat_table(config)
  if (table === null) return { ok: true }
  const seat = table[seatId]
  if (seat === undefined || seat === null) return { ok: false, message: `unknown seat ${seatId}` }
  const cards = Array.isArray(seat.cards) ? seat.cards : []
  if (cards.length > 0 && !cards.some((entry) => (typeof entry === 'string' ? entry : entry?.path) === card)) {
    return { ok: false, message: `card ${card} is not assigned to ${seatId}` }
  }
  return { ok: true }
}
const object_keys = (card, objects) => [
  ...objects.crtcs.map((id) => `${card}:crtc:${id}`),
  ...objects.connectors.map((id) => `${card}:connector:${id}`),
  ...objects.planes.map((id) => `${card}:plane:${id}`),
]
const owned_by = (owners, keys) => keys.map((key) => owners.get(key)).find((owner) => owner !== undefined) ?? null
const lease_meta = (lease) => ({
  leaseId: lease.leaseId,
  seat: lease.seat,
  card: lease.card,
  objects: lease.objects,
  createdAt: lease.createdAt,
})
export const create_lease_broker = (options = {}) => {
  const leases = new Map()
  const owners = new Map()
  const seats = options.seats ?? null
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const create = options.create_lease ?? null
  const revoke = options.revoke_lease ?? null
  const release = options.release_lease ?? null
  let next_id = Number.isInteger(options.first_lease_id) ? options.first_lease_id : 1
  const fail = (message, error = 'error') => ({ ok: true, reply: error_reply(message, error), fd: null })
  const allocate_id = (requested) => {
    if (Number.isInteger(requested) && requested >= 0 && !leases.has(requested)) return requested
    let candidate = next_id
    while (leases.has(candidate)) candidate += 1
    next_id = candidate + 1
    return candidate
  }
  const reserve_lease = async (request) => {
    const allowed = card_of_seat(seats, request.seat, request.card)
    if (!allowed.ok) return { fail: [allowed.message, 'forbidden'] }
    const keys = object_keys(request.card, request.objects)
    const owner = owned_by(owners, keys)
    if (owner !== null) return { fail: [`object set is already leased (${owner.seat})`, 'busy'] }
    if (typeof create !== 'function') return { fail: ['no DRM master available for leases', 'unsupported'] }
    const created = await attempt(() => create(request.card, request.objects))
    if (created instanceof Error) return { fail: [created.message, 'lease'] }
    if (created === null || created === undefined || created.ok === false) {
      return { fail: [created?.message ?? 'lease creation failed', created?.error ?? 'lease'] }
    }
    return { created, keys }
  }
  const store_lease = (request, created, keys) => {
    const leaseId = allocate_id(created.leaseId)
    const lease = { leaseId, seat: request.seat, card: request.card, objects: request.objects, createdAt: now() }
    leases.set(leaseId, lease)
    for (const key of keys) owners.set(key, lease)
    return leaseId
  }
  const handle_lease = async (request) => {
    const reserved = await reserve_lease(request)
    if (reserved.fail !== undefined) return fail(reserved.fail[0], reserved.fail[1])
    const leaseId = store_lease(request, reserved.created, reserved.keys)
    return { ok: true, reply: ok_reply(leaseId), fd: reserved.created.fd ?? LEASE_FD_TOKEN }
  }
  const drop_lease = (lease) => {
    leases.delete(lease.leaseId)
    for (const [key, owner] of [...owners.entries()]) if (owner.leaseId === lease.leaseId) owners.delete(key)
  }
  const failed_revoke = async (lease) => {
    const revoked = await attempt(() => revoke(lease))
    if (revoked instanceof Error) return fail(revoked.message, 'revoke')
    if (revoked && revoked.ok === false) return fail(revoked.message ?? 'revoke failed', 'revoke')
    return null
  }
  const remove_lease = async (request) => {
    const lease = leases.get(request.leaseId)
    if (lease === undefined) return fail(`unknown lease ${request.leaseId}`, 'notfound')
    if (request.op === 'revoke' && typeof revoke === 'function') {
      const revoked = await failed_revoke(lease)
      if (revoked !== null) return revoked
    }
    if (request.op === 'release' && typeof release === 'function') {
      await attempt(() => release(lease))
    }
    drop_lease(lease)
    return { ok: true, reply: ok_reply(request.leaseId), fd: null }
  }
  const handle = async (raw) => {
    const checked = validate_lease_request(raw)
    if (!checked.ok) return fail(checked.errors.join('; '), 'invalid')
    const request = checked.request
    if (request.op === 'status') {
      return { ok: true, reply: { ok: true, leases: [...leases.values()].map(lease_meta) }, fd: null }
    }
    if (request.op === 'release' || request.op === 'revoke') return await remove_lease(request)
    return await handle_lease(request)
  }
  return {
    handle,
    leases: () => [...leases.values()].map(lease_meta),
    owner_of: (card, objects) => owned_by(owners, object_keys(card, objects)),
  }
}

import { is_card_path, is_seat_id } from './model.js'

export const SEATD_SOCKET = '/run/dominux/seatd.sock'
export const LEASE_OPS = Object.freeze(['lease', 'release', 'revoke', 'status'])
export const LEASE_FD_TOKEN = -1
export const MAX_LEASE_LINE_BYTES = 64 * 1024
export const MAX_LEASE_FDS = 1

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const is_object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

export const is_lease_id = (value) => Number.isInteger(value) && value >= 0
export const is_fd = (value) => Number.isInteger(value) && value >= 0
export const is_fd_token = (value) => Number.isInteger(value) && value >= -1

const id_array = (errors, value, label, required) => {
  if (value === undefined) {
    if (required) errors.push(`${label} must contain at least one id`)
    return []
  }
  if (!Array.isArray(value)) {
    errors.push(`${label} must be an array`)
    return []
  }
  if (required && value.length === 0) errors.push(`${label} must contain at least one id`)
  const seen = new Set()
  const out = []
  value.forEach((item, index) => {
    if (!Number.isInteger(item) || item <= 0) {
      errors.push(`${label}[${index}] must be a positive integer`)
      return
    }
    if (seen.has(item)) {
      errors.push(`${label} repeats ${item}`)
      return
    }
    seen.add(item)
    out.push(item)
  })
  return out
}

export const validate_lease_objects = (raw) => {
  const errors = []
  if (!is_object(raw)) return { ok: false, errors: ['lease objects must be an object'] }
  const crtcs = id_array(errors, raw.crtcs, 'crtcs', true)
  const connectors = id_array(errors, raw.connectors, 'connectors', true)
  const planes = id_array(errors, raw.planes, 'planes', false)
  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, objects: { crtcs, connectors, planes } }
}

export const validate_lease_request = (raw) => {
  if (!is_object(raw)) return { ok: false, errors: ['lease request must be an object'] }
  if (!LEASE_OPS.includes(raw.op)) return { ok: false, errors: [`unknown lease op ${JSON.stringify(raw.op)}`] }
  if (raw.op === 'status') return { ok: true, request: { op: 'status' } }
  if (raw.op === 'release' || raw.op === 'revoke') {
    if (!is_lease_id(raw.leaseId)) return { ok: false, errors: ['leaseId must be a non-negative integer'] }
    return { ok: true, request: { op: raw.op, leaseId: raw.leaseId } }
  }
  const errors = []
  if (!is_seat_id(raw.seat)) errors.push('lease seat must be a valid seat id')
  if (!is_card_path(raw.card)) errors.push('lease card must be /dev/dri/cardN')
  const objects = validate_lease_objects(raw.objects)
  if (!objects.ok) errors.push(...objects.errors)
  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, request: { op: 'lease', seat: raw.seat, card: raw.card, objects: objects.objects } }
}

export const validate_lease_reply = (raw) => {
  if (!is_object(raw)) return { ok: false, errors: ['lease reply must be an object'] }
  if (typeof raw.ok !== 'boolean') return { ok: false, errors: ['lease reply ok must be a boolean'] }
  if (raw.ok === false) {
    const errors = []
    if (raw.error !== undefined && (typeof raw.error !== 'string' || raw.error === '')) errors.push('error must be a non-empty string')
    if (raw.message !== undefined && (typeof raw.message !== 'string' || raw.message === '')) errors.push('message must be a non-empty string')
    if (raw.error === undefined && raw.message === undefined) errors.push('error reply needs an error or message')
    if (errors.length > 0) return { ok: false, errors }
    return {
      ok: true,
      reply: {
        ok: false,
        ...(raw.error === undefined ? {} : { error: raw.error }),
        ...(raw.message === undefined ? {} : { message: raw.message }),
      },
    }
  }
  const errors = []
  if (raw.leaseId !== undefined && !is_lease_id(raw.leaseId)) errors.push('leaseId must be a non-negative integer')
  if (raw.fd !== undefined && !is_fd_token(raw.fd)) errors.push('fd must be -1 or a non-negative integer')
  if (raw.leaseId === undefined && raw.fd !== undefined) errors.push('fd without leaseId is not a lease reply')
  if (errors.length > 0) return { ok: false, errors }
  if (raw.leaseId !== undefined) {
    return { ok: true, reply: { ...raw, fd: raw.fd === undefined ? LEASE_FD_TOKEN : raw.fd } }
  }
  return { ok: true, reply: { ...raw } }
}

export const lease_request = ({ seat, card, objects } = {}) => ({ op: 'lease', seat, card, objects })
export const release_request = (leaseId) => ({ op: 'release', leaseId })
export const revoke_request = (leaseId) => ({ op: 'revoke', leaseId })
export const status_request = () => ({ op: 'status' })
export const ok_reply = (leaseId, fd = LEASE_FD_TOKEN) => ({ ok: true, leaseId, fd })
export const error_reply = (message, error = 'error') => ({ ok: false, error, message })

const validate_fds = (fds) => {
  if (!Array.isArray(fds)) return { ok: false, errors: ['fds must be an array'] }
  if (fds.length > MAX_LEASE_FDS) return { ok: false, errors: [`at most ${MAX_LEASE_FDS} fd may be passed`] }
  for (const [index, fd] of fds.entries()) {
    if (!is_fd(fd)) return { ok: false, errors: [`fds[${index}] must be a non-negative integer`] }
  }
  return { ok: true, fds: [...fds] }
}

const validate_message = (message) => (message?.op !== undefined ? validate_lease_request(message) : validate_lease_reply(message))

const canonical_message = (checked) => (checked.request !== undefined ? checked.request : checked.reply)

export const encode_lease_frame = (message, fds = []) => {
  const checked = validate_message(message)
  if (!checked.ok) return checked
  const checked_fds = validate_fds(fds)
  if (!checked_fds.ok) return checked_fds
  const canonical = canonical_message(checked)
  const bytes = encoder.encode(`${JSON.stringify(canonical)}\n`)
  if (bytes.length > MAX_LEASE_LINE_BYTES) return { ok: false, errors: [`lease frame exceeds ${MAX_LEASE_LINE_BYTES} bytes`] }
  return { ok: true, bytes, fds: checked_fds.fds, message: canonical }
}

const parse_json = (text) => {
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch (error) {
    return { ok: false, errors: [`invalid lease JSON: ${error.message}`] }
  }
}

export const decode_lease_frame = (bytes, fds = []) => {
  const input = typeof bytes === 'string' ? encoder.encode(bytes) : bytes
  if (!(input instanceof Uint8Array)) return { ok: false, errors: ['lease frame must be bytes'] }
  if (input.length === 0) return { ok: false, errors: ['lease frame is empty'] }
  if (input.length > MAX_LEASE_LINE_BYTES) return { ok: false, errors: [`lease frame exceeds ${MAX_LEASE_LINE_BYTES} bytes`] }
  const checked_fds = validate_fds(fds)
  if (!checked_fds.ok) return checked_fds
  const text = decoder.decode(input)
  const line = text.endsWith('\n') ? text.slice(0, -1) : text
  if (line === '' || line.includes('\n')) return { ok: false, errors: ['lease frame must be one JSON line'] }
  const parsed = parse_json(line)
  if (!parsed.ok) return parsed
  const checked = validate_message(parsed.value)
  if (!checked.ok) return checked
  return { ok: true, message: canonical_message(checked), fds: checked_fds.fds }
}

export const lease_fd = (reply, fds = []) => {
  if (!is_object(reply) || reply.ok !== true || !is_lease_id(reply.leaseId)) return new Error('not a lease success reply')
  if (is_fd(reply.fd)) return reply.fd
  if (Array.isArray(fds) && fds.length === 1 && is_fd(fds[0])) return fds[0]
  return new Error('lease reply is missing its fd')
}

import { MGMT_EV } from './mgmt/events.js'
import {
  cancel_pair_device, pair_device, pin_code_neg_reply, pin_code_reply, user_confirm_neg_reply,
  user_confirm_reply, user_passkey_neg_reply, user_passkey_reply,
} from './mgmt/ops.js'
import { capability_io } from './agent_bridge.js'
import { device_path } from './dbus/objects.js'
import { ERROR, bluez_error, named_error } from './dbus/names.js'

const noop = () => {}
const the_error = (error) => error
const ADDRESS_PATTERN = /^[0-9a-f]{2}(?::[0-9a-f]{2}){5}$/i

const normalize_address = (value) => {
  if (typeof value !== 'string') return null
  const text = value.trim().toUpperCase()
  return ADDRESS_PATTERN.test(text) ? text : null
}

const random_pin = () => {
  const words = new Uint32Array(1)
  globalThis.crypto.getRandomValues(words)
  return String(words[0] % 1000000).padStart(6, '0')
}

const agent_failure = (error) => {
  const name = error?.name
  if (typeof name === 'string' && (name.startsWith('org.bluez.') || name.startsWith('org.freedesktop.')) && name !== ERROR.NoReply) {
    return named_error(name, error.message || name)
  }
  if (name === ERROR.NoReply || name === 'timeout') return bluez_error('Canceled', 'agent timed out')
  return bluez_error('Failed', error?.message || 'agent failed')
}

const pin_error = () => bluez_error('Rejected', 'invalid PIN')

export const create_pairing = ({
  index,
  request,
  agents,
  adapter_path = '/org/bluez/hci0',
  now = Date.now,
  timeout_ms = 30000,
  pin = random_pin,
  on_finish = noop,
} = {}) => {
  const sessions = new Map()

  const path_for = (address) => device_path(adapter_path, address)

  const send = async (frame) => {
    const reply = await request(frame)
    return reply instanceof Error ? reply : null
  }

  const finish = (session, error = null) => {
    if (session.settled) return
    session.settled = true
    session.prompt_token += 1
    if (session.pending !== null) {
      session.pending = null
      Promise.resolve().then(() => agents.cancel(session.agent)).catch(noop)
    }
    if (sessions.get(session.address) === session) sessions.delete(session.address)
    session.resolve(error)
    on_finish(session.address, error)
  }

  const prompt = (session, member, signature, body, on_success, on_error) => {
    const token = ++session.prompt_token
    session.pending = member
    const remaining = Math.max(1, session.deadline - now())
    const pending = Promise.resolve()
      .then(() => agents.call(session.agent, member, signature, body, { timeout_ms: remaining }))
      .catch(the_error)
    return pending.then(async (reply) => {
      if (session.settled || session.prompt_token !== token) return null
      if (reply instanceof Error) {
        session.pending = null
        const negative = await on_error(reply)
        if (!session.settled) finish(session, agent_failure(reply))
        return negative
      }
      session.pending = null
      return on_success(reply)
    })
  }

  const send_reply_and_fail = async (session, frame, error) => {
    const failure = await send(frame)
    if (!session.settled) finish(session, failure instanceof Error ? failure : error)
  }

  const sync_result = async (session, frame, on_ok_error = null) => {
    const failure = await send(frame)
    if (failure instanceof Error && !session.settled) finish(session, failure)
    else if (on_ok_error !== null && !session.settled) finish(session, on_ok_error)
    return null
  }

  const confirm = (session, event) => {
    const path = path_for(session.address)
    return prompt(
      session,
      'RequestConfirmation',
      'ou',
      [path, event.value],
      () => sync_result(session, user_confirm_reply(index, session.address, session.address_type)),
      () => send(user_confirm_neg_reply(index, session.address, session.address_type)),
    )
  }

  const passkey = (session) => {
    const path = path_for(session.address)
    return prompt(
      session,
      'RequestPasskey',
      'o',
      [path],
      (reply) => {
        const value = Array.isArray(reply) ? reply[0] : reply
        if (!Number.isInteger(value) || value < 0 || value > 999999) {
          return send_reply_and_fail(
            session,
            user_passkey_neg_reply(index, session.address, session.address_type),
            bluez_error('Rejected', 'invalid passkey'),
          )
        }
        return sync_result(session, user_passkey_reply(index, session.address, value, session.address_type))
      },
      () => send(user_passkey_neg_reply(index, session.address, session.address_type)),
    )
  }

  const pin_request = (session) => {
    const path = path_for(session.address)
    const capability = session.agent.capability
    const negative = () => pin_code_neg_reply(index, session.address, session.address_type)
    if (capability === 'NoInputNoOutput') {
      return send_reply_and_fail(session, negative(), bluez_error('NotSupported', 'agent cannot enter a PIN'))
    }
    if (capability === 'DisplayOnly' || capability === 'DisplayYesNo') {
      const code = pin()
      return prompt(
        session,
        'DisplayPinCode',
        'os',
        [path, code],
        () => sync_result(session, pin_code_reply(index, session.address, code, session.address_type)),
        () => send(negative()),
      )
    }
    return prompt(
      session,
      'RequestPinCode',
      'o',
      [path],
      (reply) => {
        const value = Array.isArray(reply) ? reply[0] : reply
        if (typeof value !== 'string' || value.length === 0 || value.length > 16) {
          return send_reply_and_fail(session, negative(), pin_error())
        }
        return sync_result(session, pin_code_reply(index, session.address, value, session.address_type))
      },
      () => send(negative()),
    )
  }

  const passkey_notify = (session, event) => {
    const path = path_for(session.address)
    return agents.call(session.agent, 'DisplayPasskey', 'ouq', [path, event.passkey, event.entered])
      .then(() => null, the_error)
  }

  const pair = async (sender, device, options = {}) => {
    const request_ = sender !== null && typeof sender === 'object' ? sender : null
    const who = request_ === null ? sender : request_.sender
    const target = request_ === null ? device : request_
    const opts = request_ === null ? options : (device ?? {})
    const address = normalize_address(target?.address ?? opts.address)
    if (address === null) return bluez_error('InvalidArguments', 'invalid device address')
    if (sessions.has(address)) return bluez_error('InProgress', 'pairing already in progress')
    const agent = agents.select(who)
    if (agent === null) return bluez_error('NotAuthorized', 'no agent registered')
    const address_type = target?.address_type ?? opts.address_type ?? 0
    const { promise, resolve } = Promise.withResolvers()
    promise.catch(noop)
    const session = {
      address,
      address_type,
      sender: who,
      agent,
      io_cap: capability_io(agent.capability),
      deadline: now() + timeout_ms,
      pending: null,
      prompt_token: 0,
      settled: false,
      resolve,
    }
    sessions.set(address, session)
    const frame = pair_device(index, address, session.io_cap, address_type)
    const reply = await request(frame)
    if (reply instanceof Error) finish(session, reply)
    return promise
  }

  const cancel = async (address) => {
    const normalized = normalize_address(address)
    const session = normalized === null ? undefined : sessions.get(normalized)
    if (session === undefined) return bluez_error('Failed', 'No pairing in progress')
    const pending = send(cancel_pair_device(index, session.address, session.address_type))
    finish(session, bluez_error('Canceled', 'pairing canceled'))
    const failure = await pending
    return failure instanceof Error ? failure : null
  }

  const cancel_where = async (predicate, reason) => {
    const matching = [...sessions.values()].filter(predicate)
    if (matching.length === 0) return null
    const pending = matching.map((session) => {
      const frame = cancel_pair_device(index, session.address, session.address_type)
      const reply = send(frame)
      finish(session, bluez_error('Canceled', reason))
      return reply
    })
    await Promise.all(pending)
    return null
  }

  const disconnect = (sender) =>
    cancel_where((session) => session.sender === sender || session.agent.owner === sender, 'client disconnected')

  const agent_gone = (owner, path = null) =>
    cancel_where(
      (session) => session.agent.owner === owner && (path === null || session.agent.path === path),
      'agent disconnected',
    )

  const handle_event = (event) => {
    if (event === null || typeof event !== 'object') return null
    const address = normalize_address(event.address ?? event.key?.address)
    if (event.event === MGMT_EV.PASSKEY_NOTIFY) {
      const session = address === null ? undefined : sessions.get(address)
      if (session === undefined || session.settled) return null
      return passkey_notify(session, event)
    }
    const session = address === null ? undefined : sessions.get(address)
    if (session === undefined || session.settled) return null
    switch (event.event) {
      case MGMT_EV.USER_CONFIRM_REQUEST:
        return confirm(session, event)
      case MGMT_EV.USER_PASSKEY_REQUEST:
        return passkey(session)
      case MGMT_EV.PIN_CODE_REQUEST:
        return pin_request(session)
      case MGMT_EV.AUTH_FAILED:
        finish(session, named_error(event.error ?? ERROR.Failed, `authentication failed (${event.status})`))
        return null
      case MGMT_EV.CONNECT_FAILED:
        finish(session, named_error(event.error ?? ERROR.Failed, `connect failed (${event.status})`))
        return null
      case MGMT_EV.NEW_LINK_KEY:
      case MGMT_EV.NEW_LONG_TERM_KEY:
        finish(session, null)
        return null
      default:
        return null
    }
  }

  const forget = (address, reason = 'device removed') => {
    const normalized = normalize_address(address)
    const session = normalized === null ? undefined : sessions.get(normalized)
    if (session === undefined) return false
    finish(session, bluez_error('Canceled', reason))
    return true
  }

  const close = (reason = 'bluetooth service stopped') => {
    for (const session of [...sessions.values()]) finish(session, bluez_error('Canceled', reason))
  }

  const tick = async (at = now()) => {
    let expired = 0
    for (const session of [...sessions.values()]) {
      if (session.settled || at < session.deadline) continue
      expired += 1
      send(cancel_pair_device(index, session.address, session.address_type)).catch(noop)
      finish(session, bluez_error('Canceled', 'pairing timed out'))
    }
    await Promise.resolve()
    return expired
  }

  return {
    pair,
    cancel,
    forget,
    disconnect,
    agent_gone,
    handle_event,
    close,
    tick,
    status: (address) => {
      const normalized = normalize_address(address)
      return normalized === null ? null : sessions.get(normalized) ?? null
    },
    active: () => [...sessions.keys()],
  }
}

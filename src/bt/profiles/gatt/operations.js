import {
  ATT_ERROR, ATT_MTU_DEFAULT, ATT_MTU_MAX, ATT_MTU_MIN, ATT_OP,
} from '../att/constants.js'
import { as_bytes, concat } from '../att/bytes.js'
import { decode_pdu } from '../att/decode.js'
import {
  encode_exchange_mtu_request, encode_execute_write_request, encode_handle_value_confirmation,
  encode_prepare_write_request, encode_read_blob_request, encode_read_request, encode_write_command,
  encode_write_request,
} from '../att/encode.js'
import { error_from_response } from '../att/errors.js'
import {
  CCCD_DISABLE, CCCD_INDICATE, CCCD_NOTIFY, GATT_DESCRIPTOR, GATT_PROPERTIES,
} from './constants.js'
import { same_uuid } from './uuid.js'

const the_error = (error) => error
const noop = () => {}

const fail = (message) => new Error(`gatt: ${message}`)

const is_error = (result) => result instanceof Error

const subscription_of = (target, options) => {
  if (typeof target === 'number') {
    const handle = options.cccd_handle
    if (!Number.isInteger(handle)) return fail('CCCD handle is required')
    return { notify_handle: target, cccd_handle: handle }
  }
  const notify_handle = target?.value_handle
  if (!Number.isInteger(notify_handle)) return fail('invalid characteristic')
  const descriptor = options.descriptor ?? (target.descriptors ?? [])
    .find((entry) => same_uuid(entry.uuid, GATT_DESCRIPTOR.CCCD))
  const cccd_handle = options.cccd_handle ?? descriptor?.handle
  if (!Number.isInteger(cccd_handle)) return fail('CCCD descriptor not found')
  return { notify_handle, cccd_handle }
}

export const create_operations = ({
  state, transact, send = null, max_long_read = 4096, on_error = noop,
} = {}) => {
  const emit = (bytes) => {
    if (typeof send !== 'function') return Promise.resolve(fail('transport cannot send'))
    return Promise.resolve().then(() => send(bytes)).catch(the_error)
  }

  const exchange_mtu = async (client_mtu = ATT_MTU_MAX) => {
    if (!Number.isInteger(client_mtu) || client_mtu < ATT_MTU_MIN || client_mtu > ATT_MTU_MAX) {
      return fail('client MTU out of range')
    }
    const response = await transact(
      encode_exchange_mtu_request(client_mtu),
      [ATT_OP.EXCHANGE_MTU_RESPONSE],
    )
    if (response instanceof Error) {
      if (response.att_error === ATT_ERROR.REQUEST_NOT_SUPPORTED) return state.mtu
      return response
    }
    const negotiated = Math.min(client_mtu, response.mtu)
    if (negotiated < ATT_MTU_MIN) return fail('server MTU below minimum')
    state.mtu = negotiated
    if (typeof state.on_mtu === 'function') state.on_mtu(negotiated)
    return negotiated
  }

  const reset_mtu = () => {
    state.mtu = ATT_MTU_DEFAULT
    if (typeof state.on_mtu === 'function') state.on_mtu(ATT_MTU_DEFAULT)
    return state.mtu
  }

  const read = async (handle, options = {}) => {
    const limit = Number.isInteger(options.max_length) ? options.max_length : max_long_read
    const chunks = []
    let offset = 0
    for (;;) {
      const request = offset === 0
        ? encode_read_request(handle)
        : encode_read_blob_request(handle, offset)
      const expected = offset === 0 ? ATT_OP.READ_RESPONSE : ATT_OP.READ_BLOB_RESPONSE
      const response = await transact(request, [expected])
      if (response instanceof Error) {
        if (offset > 0 &&
          (response.att_error === ATT_ERROR.ATTRIBUTE_NOT_LONG ||
            response.att_error === ATT_ERROR.INVALID_OFFSET)) {
          return concat(chunks)
        }
        return response
      }
      chunks.push(response.value)
      offset += response.value.length
      if (response.value.length < state.mtu - 1) break
      if (offset >= limit) break
      if (response.value.length === 0) break
    }
    return concat(chunks)
  }

  const write_request = async (handle, bytes) => {
    if (bytes.length <= state.mtu - 3) {
      const response = await transact(
        encode_write_request(handle, bytes),
        [ATT_OP.WRITE_RESPONSE],
      )
      return is_error(response) ? response : null
    }
    return write_long(handle, bytes)
  }

  const write_long = async (handle, bytes) => {
    const chunk_size = state.mtu - 5
    if (chunk_size <= 0) return fail('MTU too small for long write')
    let offset = 0
    while (offset < bytes.length) {
      const chunk = bytes.subarray(offset, offset + chunk_size)
      const response = await transact(
        encode_prepare_write_request(handle, offset, chunk),
        [ATT_OP.PREPARE_WRITE_RESPONSE],
      )
      if (response instanceof Error) {
        await transact(encode_execute_write_request(0), [ATT_OP.EXECUTE_WRITE_RESPONSE])
        return response
      }
      if (response.handle !== handle || response.offset !== offset ||
        response.value.length !== chunk.length ||
        !response.value.every((byte, index) => byte === chunk[index])) {
        return fail('prepare write response mismatch')
      }
      offset += chunk.length
    }
    const executed = await transact(
      encode_execute_write_request(1),
      [ATT_OP.EXECUTE_WRITE_RESPONSE],
    )
    return is_error(executed) ? executed : null
  }

  const write = async (handle, value, options = {}) => {
    const bytes = as_bytes(value)
    if (bytes === null) return fail('value must be bytes')
    if (options.mode === 'command') {
      const result = await emit(encode_write_command(handle, bytes))
      return is_error(result) ? result : null
    }
    return write_request(handle, bytes)
  }

  const subscribe = async (target, callback, options = {}) => {
    const addresses = subscription_of(target, options)
    if (addresses instanceof Error) return addresses
    const indicate = options.indicate === true
    const value = indicate ? CCCD_INDICATE : CCCD_NOTIFY
    const written = await write(addresses.cccd_handle, value)
    if (written instanceof Error) return written
    state.subscriptions.set(addresses.notify_handle, {
      handle: addresses.notify_handle,
      cccd_handle: addresses.cccd_handle,
      value: value.slice(),
      callback: typeof callback === 'function' ? callback : null,
      indicate,
    })
    return addresses.cccd_handle
  }

  const unsubscribe = async (target) => {
    const handle = typeof target === 'number' ? target : target?.value_handle
    const entry = state.subscriptions.get(handle)
    if (entry === undefined) return null
    const written = await write(entry.cccd_handle, CCCD_DISABLE)
    if (written instanceof Error) return written
    state.subscriptions.delete(handle)
    return null
  }

  const resubscribe = async () => {
    for (const entry of state.subscriptions.values()) {
      const written = await write(entry.cccd_handle, entry.value)
      if (written instanceof Error) return written
    }
    return null
  }

  const handle_pdu = async (input) => {
    const pdu = input instanceof Uint8Array ? decode_pdu(input) : input
    if (pdu instanceof Error) return pdu
    if (pdu === null || typeof pdu !== 'object') return fail('invalid PDU')
    if (pdu.op === ATT_OP.ERROR_RESPONSE) return error_from_response(pdu)
    if (pdu.op !== ATT_OP.HANDLE_VALUE_NOTIFICATION && pdu.op !== ATT_OP.HANDLE_VALUE_INDICATION) {
      return null
    }
    const entry = state.subscriptions.get(pdu.handle)
    if (entry !== undefined && typeof entry.callback === 'function') {
      const result = await Promise.resolve()
        .then(() => entry.callback(pdu.value, {
          handle: pdu.handle,
          indication: pdu.op === ATT_OP.HANDLE_VALUE_INDICATION,
        }))
        .catch(the_error)
      if (result instanceof Error) {
        if (typeof on_error === 'function') on_error(result)
        else if (typeof state.on_error === 'function') state.on_error(result)
      }
    }
    if (pdu.op === ATT_OP.HANDLE_VALUE_INDICATION) {
      const confirmed = await emit(encode_handle_value_confirmation())
      return is_error(confirmed) ? confirmed : null
    }
    return null
  }

  const properties_of = (characteristic) => characteristic?.properties ?? 0

  const write_characteristic = async (characteristic, value, options = {}) => {
    if (characteristic === null || characteristic === undefined) return fail('characteristic not found')
    const properties = properties_of(characteristic)
    const mode = options.mode ?? (
      properties & GATT_PROPERTIES.WRITE
        ? 'request'
        : (properties & GATT_PROPERTIES.WRITE_WITHOUT_RESPONSE ? 'command' : null)
    )
    if (mode === null) return fail('characteristic is not writable')
    return write(characteristic.value_handle, value, { ...options, mode })
  }

  return {
    exchange_mtu,
    reset_mtu,
    read,
    write,
    write_command: (handle, value) => write(handle, value, { mode: 'command' }),
    write_request,
    write_long,
    subscribe,
    unsubscribe,
    resubscribe,
    handle_pdu,
    write_characteristic,
    subscriptions: () => new Map(state.subscriptions),
  }
}

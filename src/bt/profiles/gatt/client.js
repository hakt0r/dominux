import { ATT_MTU_DEFAULT, ATT_OP } from '../att/constants.js'
import { decode_pdu } from '../att/decode.js'
import { error_from_response } from '../att/errors.js'
import { create_discovery } from './discovery.js'
import { create_operations } from './operations.js'

const the_error = (error) => error
const fail = (message) => new Error(`gatt: ${message}`)

const decode_response = (response) => {
  if (response instanceof Uint8Array) return decode_pdu(response)
  if (response !== null && typeof response === 'object' && typeof response.op === 'number') return response
  return fail('invalid response')
}

export const create_gatt_client = ({
  request = null,
  send = null,
  mtu = ATT_MTU_DEFAULT,
  max_long_read = 4096,
  on_mtu = null,
  on_error = null,
} = {}) => {
  const state = {
    mtu,
    database: { services: [] },
    subscriptions: new Map(),
    on_mtu: typeof on_mtu === 'function' ? on_mtu : null,
    on_error: typeof on_error === 'function' ? on_error : null,
  }

  const transact = async (bytes, expected = null) => {
    if (bytes instanceof Error) return bytes
    if (typeof request !== 'function') return fail('no transport request function')
    const raw = await Promise.resolve().then(() => request(bytes)).catch(the_error)
    if (raw instanceof Error) return raw
    const pdu = decode_response(raw)
    if (pdu instanceof Error) return pdu
    if (pdu.op === ATT_OP.ERROR_RESPONSE) return error_from_response(pdu)
    if (Array.isArray(expected) && !expected.includes(pdu.op)) {
      return fail(`unexpected response opcode 0x${pdu.op.toString(16)}`)
    }
    return pdu
  }

  const discovery = create_discovery({ state, transact })
  const operations = create_operations({
    state,
    transact,
    send,
    max_long_read,
    on_error: (error) => state.on_error?.(error),
  })

  return {
    transact,
    get mtu() {
      return state.mtu
    },
    get database() {
      return state.database
    },
    ...discovery,
    ...operations,
  }
}

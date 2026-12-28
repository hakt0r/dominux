import { assert, test } from 'test:runner'
import { create_server } from '../src/bt/dbus/server.js'
import {
  BLUEZ_NAME,
  ERROR,
  GATT_CHARACTERISTIC_IFACE,
  GATT_DESCRIPTOR_IFACE,
  GATT_MANAGER_IFACE,
  GATT_SERVICE_IFACE,
  OBJECT_MANAGER,
  PROPERTIES,
} from '../src/bt/dbus/names.js'
import { create_gatt_manager } from '../src/bt/gatt_manager.js'
import {
  flags_from_properties,
  normalize_gatt_uuid,
  properties_from_flags,
  uuid_from_bytes,
  uuid_text,
  uuid_to_bytes,
} from '../src/bt/profiles/gatt/index.js'
import { GATT_PROPERTIES } from '../src/bt/profiles/gatt/constants.js'

export const v = (signature, value) => ({ signature, value })
export const variants = (entries) => new Map(Object.entries(entries))
export const settle = () =>
  new Promise((resolve) => {
    setTimeout(resolve, 0)
  })

export const matches = (rule, message) => {
  if (rule.type !== undefined && rule.type !== message.type) return false
  if (rule.path !== undefined && rule.path !== message.path) return false
  if (rule.interface !== undefined && rule.interface !== message.interface) return false
  if (rule.member !== undefined && rule.member !== message.member) return false
  return true
}

export const create_bus = ({ call_handler = null } = {}) => {
  const sent = []
  const calls = []
  const handlers = []
  let serial = 100
  const deliver = async (message) => {
    for (const entry of [...handlers]) {
      if (!matches(entry.rule, message)) continue
      await entry.handler(message)
    }
  }
  return {
    unique_name: ':1.10',
    sent,
    calls,
    on(rule, handler) {
      const entry = { rule, handler }
      handlers.push(entry)
      return () => {
        const at = handlers.indexOf(entry)
        if (at >= 0) handlers.splice(at, 1)
      }
    },
    send(fields) {
      sent.push(fields)
      return sent.length
    },
    emit(fields) {
      sent.push({ type: 'signal', sender: BLUEZ_NAME, ...fields })
      return sent.length
    },
    async call(request) {
      calls.push(request)
      if (typeof call_handler === 'function') {
        const result = await call_handler(request)
        return result instanceof Error ? result : (result ?? [])
      }
      return []
    },
    async pump() {
      return 0
    },
    request_name() {
      return { code: 1 }
    },
    release_name() {
      return { code: 1 }
    },
    async close() {},
    async invoke(fields) {
      const my_serial = serial + 1
      serial = my_serial
      const message = {
        type: 'method_call',
        sender: fields.sender ?? ':1.50',
        path: fields.path,
        interface: fields.interface,
        member: fields.member,
        signature: fields.signature ?? '',
        body: fields.body ?? [],
        serial: my_serial,
      }
      await deliver(message)
      const reply = [...sent].reverse().find((entry) => entry.replySerial === my_serial) ?? null
      return { message, reply }
    },
  }
}

export const battery_service = ({ value = Uint8Array.of(1, 2, 3, 4, 5), write = null } = {}) => ({
  services: [
    {
      uuid: '0000180f-0000-1000-8000-00805f9b34fb',
      primary: true,
      characteristics: [
        {
          uuid: '00002a19-0000-1000-8000-00805f9b34fb',
          flags: ['read', 'write', 'notify'],
          value,
          mtu: 64,
          ...(write === null ? {} : { write }),
          descriptors: [
            {
              uuid: '00002902-0000-1000-8000-00805f9b34fb',
              value: Uint8Array.of(0, 0),
            },
          ],
        },
      ],
    },
  ],
})

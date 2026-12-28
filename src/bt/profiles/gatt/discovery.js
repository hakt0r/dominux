import { ATT_ERROR, ATT_OP } from '../att/constants.js'
import {
  encode_find_information_request, encode_read_by_group_type_request, encode_read_by_type_request,
} from '../att/encode.js'
import { GATT_DECLARATION } from './constants.js'
import { parse_characteristics_response, parse_services_response } from './parse.js'
import { same_uuid } from './uuid.js'

const MAX_ITERATIONS = 256
const MAX_HANDLE = 0xffff

const fail = (message) => new Error(`gatt: ${message}`)

const is_not_found = (error) => error?.att_error === ATT_ERROR.ATTRIBUTE_NOT_FOUND

export const create_discovery = ({ state, transact }) => {
  const discover_services = async () => {
    const services = []
    let start = 1
    for (let step = 0; step < MAX_ITERATIONS && start <= MAX_HANDLE; step += 1) {
      const request = encode_read_by_group_type_request(start, MAX_HANDLE, GATT_DECLARATION.PRIMARY_SERVICE)
      const response = await transact(request, [ATT_OP.READ_BY_GROUP_TYPE_RESPONSE])
      if (response instanceof Error) {
        if (is_not_found(response)) break
        return response
      }
      const parsed = parse_services_response(response)
      if (parsed instanceof Error) return parsed
      if (parsed.length === 0) break
      services.push(...parsed.map((service) => ({ ...service, characteristics: [] })))
      const last = parsed[parsed.length - 1]
      if (last.end_handle >= MAX_HANDLE) break
      start = last.end_handle + 1
    }
    return services
  }

  const discover_characteristics = async (service) => {
    const characteristics = []
    let start = service.start_handle
    for (let step = 0; step < MAX_ITERATIONS && start <= service.end_handle; step += 1) {
      const request = encode_read_by_type_request(start, service.end_handle, GATT_DECLARATION.CHARACTERISTIC)
      const response = await transact(request, [ATT_OP.READ_BY_TYPE_RESPONSE])
      if (response instanceof Error) {
        if (is_not_found(response)) break
        return response
      }
      const parsed = parse_characteristics_response(response)
      if (parsed instanceof Error) return parsed
      if (parsed.length === 0) break
      characteristics.push(...parsed)
      const last = parsed[parsed.length - 1]
      if (last.declaration_handle >= service.end_handle) break
      start = last.declaration_handle + 1
    }
    const ordered = characteristics.sort((left, right) => left.declaration_handle - right.declaration_handle)
    for (let index = 0; index < ordered.length; index += 1) {
      const next = ordered[index + 1]
      const limit = next === undefined ? service.end_handle : next.declaration_handle - 1
      ordered[index] = { ...ordered[index], end_handle: Math.min(limit, service.end_handle), descriptors: [] }
    }
    return ordered
  }

  const discover_descriptors = async (characteristic) => {
    if (characteristic.value_handle >= characteristic.end_handle) return []
    const descriptors = []
    let start = characteristic.value_handle + 1
    for (let step = 0; step < MAX_ITERATIONS && start <= characteristic.end_handle; step += 1) {
      const request = encode_find_information_request(start, characteristic.end_handle)
      const response = await transact(request, [ATT_OP.FIND_INFORMATION_RESPONSE])
      if (response instanceof Error) {
        if (is_not_found(response)) break
        return response
      }
      if (response.entries.length === 0) break
      for (const entry of response.entries) {
        descriptors.push({ handle: entry.handle, uuid: entry.uuid, value: null })
      }
      const last = response.entries[response.entries.length - 1]
      if (last.handle >= characteristic.end_handle) break
      start = last.handle + 1
    }
    return descriptors
  }

  const discover_all = async ({ descriptors = true } = {}) => {
    const services = await discover_services()
    if (services instanceof Error) return services
    for (const service of services) {
      const characteristics = await discover_characteristics(service)
      if (characteristics instanceof Error) return characteristics
      if (descriptors) {
        for (const characteristic of characteristics) {
          const found = await discover_descriptors(characteristic)
          if (found instanceof Error) return found
          characteristic.descriptors = found
        }
      }
      service.characteristics = characteristics
    }
    state.database = { services }
    return state.database
  }

  const services = () => state.database.services

  const find_services = (uuid, database = state.database) =>
    (database?.services ?? []).filter((service) => same_uuid(service.uuid, uuid))

  const find_service = (uuid, database = state.database) => find_services(uuid, database)[0] ?? null

  const find_characteristics = (uuid, database = state.database) =>
    (database?.services ?? []).flatMap((service) => service.characteristics ?? [])
      .filter((characteristic) => same_uuid(characteristic.uuid, uuid))

  const find_characteristic = (uuid, database = state.database) =>
    find_characteristics(uuid, database)[0] ?? null

  const find_service_characteristic = (service_uuid, characteristic_uuid, database = state.database) => {
    const service = find_service(service_uuid, database)
    if (service === null) return null
    return (service.characteristics ?? []).find((characteristic) => same_uuid(characteristic.uuid, characteristic_uuid)) ?? null
  }

  const find_descriptor = (characteristic, uuid) =>
    (characteristic?.descriptors ?? []).find((descriptor) => same_uuid(descriptor.uuid, uuid)) ?? null

  const require_database = () => {
    if (state.database === null || state.database.services.length === 0) return fail('GATT database not discovered')
    return null
  }

  return {
    discover_services,
    discover_characteristics,
    discover_descriptors,
    discover_all,
    services,
    find_service,
    find_services,
    find_characteristic,
    find_characteristics,
    find_service_characteristic,
    find_descriptor,
    require_database,
  }
}

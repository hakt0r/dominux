// structs_input — linux/input.h structs: input_event (24 bytes) and absinfo.

import { view_of } from './structs_base.js'

export const INPUT_EVENT = Object.freeze({
  size: 24,
  sec: 0,
  usec: 8,
  type: 16,
  code: 18,
  value: 20,
})
export const INPUT_ABSINFO = Object.freeze({ size: 24, value: 0, minimum: 4, maximum: 8, fuzz: 12, flat: 16, resolution: 20 })

export const input_event_at = (view, offset) => ({
  sec: Number(view.getBigInt64(offset + INPUT_EVENT.sec, true)),
  usec: Number(view.getBigInt64(offset + INPUT_EVENT.usec, true)),
  type: view.getUint16(offset + INPUT_EVENT.type, true),
  code: view.getUint16(offset + INPUT_EVENT.code, true),
  value: view.getInt32(offset + INPUT_EVENT.value, true),
})

export const read_input_event = async (ptr) => {
  const view = await view_of(ptr, INPUT_EVENT.size)
  return input_event_at(view, 0)
}

export const read_absinfo = async (ptr) => {
  const view = await view_of(ptr, INPUT_ABSINFO.size)
  return {
    value: view.getInt32(INPUT_ABSINFO.value, true),
    minimum: view.getInt32(INPUT_ABSINFO.minimum, true),
    maximum: view.getInt32(INPUT_ABSINFO.maximum, true),
    fuzz: view.getInt32(INPUT_ABSINFO.fuzz, true),
    flat: view.getInt32(INPUT_ABSINFO.flat, true),
    resolution: view.getInt32(INPUT_ABSINFO.resolution, true),
  }
}

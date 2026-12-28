import { read_struct } from './structs_base.js'
export const INPUT_EVENT = Object.freeze({ size: 24, sec: 0, usec: 8, type: 16, code: 18, value: 20 })
export const INPUT_ABSINFO = Object.freeze({
  size: 24,
  value: 0,
  minimum: 4,
  maximum: 8,
  fuzz: 12,
  flat: 16,
  resolution: 20,
})
const ABS_ROWS = ['value', 'minimum', 'maximum', 'fuzz', 'flat', 'resolution'].map((name) => [name, 'i32', name])
export const input_event_at = (view, offset) => ({
  sec: Number(view.getBigInt64(offset + INPUT_EVENT.sec, true)),
  usec: Number(view.getBigInt64(offset + INPUT_EVENT.usec, true)),
  type: view.getUint16(offset + INPUT_EVENT.type, true),
  code: view.getUint16(offset + INPUT_EVENT.code, true),
  value: view.getInt32(offset + INPUT_EVENT.value, true),
})
export const read_absinfo = async (ptr) => read_struct(ptr, INPUT_ABSINFO, ABS_ROWS)

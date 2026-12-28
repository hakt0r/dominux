// SYNC 3.1 — counter/alarm wire layout, trigger semantics and the Await queue.

import { assert } from 'test:runner'
import { SYNC, SYNC_CHANGE_ALARM, SYNC_EVENT, SYNC_TEST_TYPE, SYNC_VALUE_TYPE } from 'rt:x11/server/protocol/sync.js'
import { system_counters } from 'rt:x11/server/ext/sync-model.js'
import { open_display } from '../src/backend/display.js'
import { open_client, request, send, u32 } from './wire.js'

const TWO32 = 4294967296
const ALL_ALARM_FIELDS = SYNC_CHANGE_ALARM.Counter | SYNC_CHANGE_ALARM.ValueType | SYNC_CHANGE_ALARM.Value |
  SYNC_CHANGE_ALARM.TestType | SYNC_CHANGE_ALARM.Delta | SYNC_CHANGE_ALARM.Events

const id_of = (client, index) => client.base | index
const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const i64 = (value) => [...u32(Math.floor(value / TWO32)), ...u32(value % TWO32)]
const i64_at = (v, offset) => v.getInt32(offset, true) * TWO32 + v.getUint32(offset + 4, true)
const major = (state) => state.byName.get('SYNC').major
const first_event = (state) => state.byName.get('SYNC').firstEvent
const first_error = (state) => state.byName.get('SYNC').firstError

const sync_request = (state, client, minor, body = []) => send(state, client, request(major(state), minor, body))

const create_counter = (state, client, id, value = 0) =>
  sync_request(state, client, SYNC.CreateCounter, [...u32(id), ...i64(value)])

const change_counter = (state, client, id, amount) =>
  sync_request(state, client, SYNC.ChangeCounter, [...u32(id), ...i64(amount)])

const set_counter = (state, client, id, value) =>
  sync_request(state, client, SYNC.SetCounter, [...u32(id), ...i64(value)])

const query_counter = (state, client, id) => {
  const out = sync_request(state, client, SYNC.QueryCounter, u32(id))
  return i64_at(view(out.bytes), 8)
}

const alarm_body = (id, fields) => {
  let mask = 0
  const values = []
  const add = (bit, bytes) => {
    mask |= bit
    values.push(...bytes)
  }
  if (fields.counter !== undefined) add(SYNC_CHANGE_ALARM.Counter, u32(fields.counter))
  if (fields.valueType !== undefined) add(SYNC_CHANGE_ALARM.ValueType, u32(fields.valueType))
  if (fields.value !== undefined) add(SYNC_CHANGE_ALARM.Value, i64(fields.value))
  if (fields.testType !== undefined) add(SYNC_CHANGE_ALARM.TestType, u32(fields.testType))
  if (fields.delta !== undefined) add(SYNC_CHANGE_ALARM.Delta, i64(fields.delta))
  if (fields.events !== undefined) add(SYNC_CHANGE_ALARM.Events, u32(fields.events))
  return [...u32(id), ...u32(mask), ...values]
}

const create_alarm = (state, client, id, fields) =>
  sync_request(state, client, SYNC.CreateAlarm, alarm_body(id, fields))

const await_body = (conditions) =>
  conditions.flatMap((condition) => [
    ...u32(condition.counter),
    ...u32(condition.valueType ?? SYNC_VALUE_TYPE.Absolute),
    ...i64(condition.value),
    ...u32(condition.testType ?? SYNC_TEST_TYPE.PositiveComparison),
    ...i64(condition.threshold ?? 0),
  ])

const counter_notify = (state, bytes, offset = 0) => {
  const v = view(bytes)
  assert.equal(v.getUint8(offset), first_event(state) + SYNC_EVENT.CounterNotify, 'CounterNotify type')
  assert.equal(v.getUint8(offset + 1), SYNC_EVENT.CounterNotify, 'CounterNotify kind')
  return {
    counter: v.getUint32(offset + 4, true),
    waitValue: i64_at(v, offset + 8),
    counterValue: i64_at(v, offset + 16),
    count: v.getUint16(offset + 28, true),
    destroyed: v.getUint8(offset + 30),
  }
}

const alarm_notify = (state, bytes, offset = 0) => {
  const v = view(bytes)
  assert.equal(v.getUint8(offset), first_event(state) + SYNC_EVENT.AlarmNotify, 'AlarmNotify type')
  assert.equal(v.getUint8(offset + 1), SYNC_EVENT.AlarmNotify, 'AlarmNotify kind')
  return {
    alarm: v.getUint32(offset + 4, true),
    counterValue: i64_at(v, offset + 8),
    alarmValue: i64_at(v, offset + 16),
    state: v.getUint8(offset + 28),
  }
}

const is_error = (out, code) => {
  assert.ok(out !== null, 'expected an error packet')
  assert.equal(out.bytes[0], 0, 'packet type is Error')
  assert.equal(out.bytes[1], code, `error code ${code}`)
  return out
}

const system_counter = (state, name) => system_counters(state).get(name)

const seed_vblank = (state, origin, ust) => {
  state.backend = { display: { outputs: [{ mode: { vrefresh: 120 } }] } }
  state.presentClock = { origin, ust, period: 8333, real: true }
}

const headless_client = async () => {
  const { state, client } = open_client()
  const display = await open_display({ allowHeadless: true, width: 32, height: 32 }, state)
  return { state, client, display }
}

export {
  alarm_body,
  alarm_notify,
  ALL_ALARM_FIELDS,
  await_body,
  change_counter,
  counter_notify,
  create_alarm,
  create_counter,
  first_error,
  first_event,
  headless_client,
  i64,
  i64_at,
  id_of,
  is_error,
  major,
  query_counter,
  seed_vblank,
  set_counter,
  sync_request,
  system_counter,
  TWO32,
  view,
}

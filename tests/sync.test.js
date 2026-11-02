// SYNC 3.1 — counter/alarm wire layout, trigger semantics and the Await queue.

import { test, assert } from 'test:runner'
import {
  SYNC, SYNC_ERROR, SYNC_EVENT, SYNC_TEST_TYPE, SYNC_VALUE_TYPE, SYNC_ALARM_STATE, SYNC_CHANGE_ALARM,
} from 'rt:x11/server/protocol/sync.js'
import { ERROR } from 'rt:x11/server/protocol/opcodes.js'
import { sync_tick, system_counters } from 'rt:x11/server/ext/sync-model.js'
import { open_display } from '../src/backend/display.js'
import { take_output } from '../src/server/connection.js'
import { open_client, request, send, u16, u32 } from './wire.js'

const TWO32 = 4294967296
const ALL_ALARM_FIELDS =
  SYNC_CHANGE_ALARM.Counter | SYNC_CHANGE_ALARM.ValueType | SYNC_CHANGE_ALARM.Value |
  SYNC_CHANGE_ALARM.TestType | SYNC_CHANGE_ALARM.Delta | SYNC_CHANGE_ALARM.Events

const id_of = (client, index) => client.base | index
const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const i64 = (value) => [...u32(Math.floor(value / TWO32)), ...u32(value % TWO32)]
const i64_at = (v, offset) => v.getInt32(offset, true) * TWO32 + v.getUint32(offset + 4, true)
const major = (state) => state.byName.get('SYNC').major
const first_event = (state) => state.byName.get('SYNC').firstEvent
const first_error = (state) => state.byName.get('SYNC').firstError

const sync_request = (state, client, minor, body = []) =>
  send(state, client, request(major(state), minor, body))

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

await test('Initialize answers SYNC 3.1 and consumes the client version', () => {
  const { state, client } = open_client()
  const out = sync_request(state, client, SYNC.Initialize, [3, 1])
  assert.equal(out.bytes[0], 1, 'it is a reply')
  assert.equal(out.bytes.length, 32, 'a reply slot is 32 bytes')
  assert.equal(out.bytes[8], 3, 'major version')
  assert.equal(out.bytes[9], 1, 'minor version')
})

await test('ListSystemCounters writes 14-byte headers with the name at byte 14', () => {
  const { state, client } = open_client()
  const out = sync_request(state, client, SYNC.ListSystemCounters)
  const v = view(out.bytes)
  assert.equal(v.getUint32(8, true), 2, 'SERVERTIME and MSC')
  const first = out.bytes.subarray(32)
  assert.equal(view(first).getUint32(0, true), system_counter(state, 'SERVERTIME').id, 'counter id')
  assert.equal(view(first).getInt32(4, true), 0, 'resolution_hi')
  assert.equal(view(first).getUint32(8, true), 1, 'resolution_lo')
  assert.equal(view(first).getUint16(12, true), 10, 'name_length')
  assert.equal(new TextDecoder().decode(first.subarray(14, 24)), 'SERVERTIME', 'name sits at byte 14')
  assert.equal(new TextDecoder().decode(first.subarray(24 + 14, 24 + 17)), 'MSC', 'second entry follows the padded name')
})

await test('CreateCounter, SetCounter, ChangeCounter and QueryCounter round trip', () => {
  const { state, client } = open_client()
  const id = id_of(client, 0x100)
  assert.equal(create_counter(state, client, id, 7), null, 'CreateCounter has no reply')
  assert.equal(query_counter(state, client, id), 7, 'initial value')
  assert.equal(set_counter(state, client, id, 1000), null, 'SetCounter has no reply')
  assert.equal(query_counter(state, client, id), 1000, 'value after SetCounter')
  assert.equal(change_counter(state, client, id, -250), null, 'ChangeCounter has no reply')
  assert.equal(query_counter(state, client, id), 750, 'value after ChangeCounter')
  assert.equal(set_counter(state, client, id, -5), null, 'negative values are allowed')
  assert.equal(query_counter(state, client, id), -5, 'QueryCounter keeps the sign')
})

await test('counter operations report first_error + BadCounter', () => {
  const { state, client } = open_client()
  const out = sync_request(state, client, SYNC.QueryCounter, u32(id_of(client, 0x101)))
  is_error(out, first_error(state) + SYNC_ERROR.Counter)
  assert.equal(out.bytes[10], major(state), 'the failing major opcode')
  assert.equal(out.bytes[8] | (out.bytes[9] << 8), 5, 'the failing minor opcode')
})

await test('CreateCounter on a used id is BadIDChoice and on a system counter is BadAccess', () => {
  const { state, client } = open_client()
  const id = id_of(client, 0x102)
  create_counter(state, client, id, 0)
  is_error(create_counter(state, client, id, 0), ERROR.IDChoice)
  const system = system_counter(state, 'SERVERTIME')
  is_error(set_counter(state, client, system.id, 0), ERROR.Access)
  is_error(change_counter(state, client, system.id, 1), ERROR.Access)
  is_error(sync_request(state, client, SYNC.DestroyCounter, u32(system.id)), ERROR.Access)
})

await test('QueryCounter reads a live SERVERTIME counter', () => {
  const { state, client } = open_client()
  const system = system_counter(state, 'SERVERTIME')
  const value = query_counter(state, client, system.id)
  assert.ok(Math.abs(value - Date.now()) < 2000, 'SERVERTIME tracks Date.now() in milliseconds')
})

await test('a positive-comparison alarm fires one AlarmNotify with the trigger value', () => {
  const { state, client } = open_client()
  const counter = id_of(client, 0x110)
  const alarm = id_of(client, 0x111)
  create_counter(state, client, counter, 0)
  assert.equal(create_alarm(state, client, alarm, {
    counter, valueType: SYNC_VALUE_TYPE.Absolute, value: 5,
    testType: SYNC_TEST_TYPE.PositiveComparison, delta: 0, events: 1,
  }), null, 'CreateAlarm has no reply while the trigger is false')

  assert.equal(change_counter(state, client, counter, 4), null, 'below the threshold')
  const out = change_counter(state, client, counter, 1)
  assert.equal(out.bytes.length, 32, 'one 32-byte event')
  const event = alarm_notify(state, out.bytes)
  assert.equal(event.alarm, alarm, 'the alarm id')
  assert.equal(event.counterValue, 5, 'the counter value at delivery')
  assert.equal(event.alarmValue, 5, 'the trigger value')
  assert.equal(event.state, SYNC_ALARM_STATE.Inactive, 'delta 0 comparison deactivates')
  assert.equal(change_counter(state, client, counter, 1), null, 'an inactive alarm stays quiet')
})

await test('delta re-arms a comparison alarm past the counter value', () => {
  const { state, client } = open_client()
  const counter = id_of(client, 0x120)
  const alarm = id_of(client, 0x121)
  create_counter(state, client, counter, 0)
  create_alarm(state, client, alarm, {
    counter, valueType: SYNC_VALUE_TYPE.Absolute, value: 3,
    testType: SYNC_TEST_TYPE.PositiveComparison, delta: 2, events: 1,
  })
  const fired = alarm_notify(state, change_counter(state, client, counter, 7).bytes)
  assert.equal(fired.alarmValue, 3, 'the event carries the old trigger value')
  const reply = sync_request(state, client, SYNC.QueryAlarm, u32(alarm))
  assert.equal(reply.bytes.length, 40, 'QueryAlarm is a 40-byte reply')
  const query = view(reply.bytes)
  assert.equal(query.getUint32(8, true), counter, 'QueryAlarm reports the counter')
  assert.equal(i64_at(query, 16), 9, 'the trigger advanced to the next delta')
  assert.equal(query.getUint32(24, true), SYNC_TEST_TYPE.PositiveComparison, 'test type')
  assert.equal(i64_at(query, 28), 2, 'delta')
  assert.equal(query.getUint8(36), 1, 'events selected')
  assert.equal(query.getUint8(37), SYNC_ALARM_STATE.Active, 'still active')
})

await test('a relative alarm resolves its trigger value against the counter at creation', () => {
  const { state, client } = open_client()
  const counter = id_of(client, 0x130)
  const alarm = id_of(client, 0x131)
  create_counter(state, client, counter, 10)
  create_alarm(state, client, alarm, {
    counter, valueType: SYNC_VALUE_TYPE.Relative, value: 5,
    testType: SYNC_TEST_TYPE.PositiveComparison, delta: 0, events: 1,
  })
  const query = view(sync_request(state, client, SYNC.QueryAlarm, u32(alarm)).bytes)
  assert.equal(i64_at(query, 16), 15, 'wait value became absolute 15')
  const event = alarm_notify(state, change_counter(state, client, counter, 5).bytes)
  assert.equal(event.alarmValue, 15, 'the alarm fired at the resolved value')
})

await test('positive transitions fire only on the crossing', () => {
  const { state, client } = open_client()
  const counter = id_of(client, 0x140)
  const alarm = id_of(client, 0x141)
  create_counter(state, client, counter, 0)
  create_alarm(state, client, alarm, {
    counter, valueType: SYNC_VALUE_TYPE.Absolute, value: 3,
    testType: SYNC_TEST_TYPE.PositiveTransition, delta: 1, events: 1,
  })
  assert.equal(change_counter(state, client, counter, 5).bytes.constructor, Uint8Array, 'a jump still crosses once')
  assert.equal(change_counter(state, client, counter, 5), null, 'a second increasing step is not a transition')
})

await test('ChangeAlarm applies only the selected fields', () => {
  const { state, client } = open_client()
  const counter = id_of(client, 0x150)
  const alarm = id_of(client, 0x151)
  create_counter(state, client, counter, 0)
  create_alarm(state, client, alarm, { counter, value: 100, delta: 0, events: 0 })
  const out = sync_request(state, client, SYNC.ChangeAlarm, [
    ...u32(alarm), ...u32(SYNC_CHANGE_ALARM.Value | SYNC_CHANGE_ALARM.TestType),
    ...i64(4), ...u32(SYNC_TEST_TYPE.PositiveComparison),
  ])
  assert.equal(out, null, 'ChangeAlarm has no reply')
  assert.equal(change_counter(state, client, counter, 4), null, 'events were deselected with events: 0')
  const query = view(sync_request(state, client, SYNC.QueryAlarm, u32(alarm)).bytes)
  assert.equal(query.getUint8(36), 0, 'events stay deselected')
})

await test('ChangeAlarm rejects a delta with the wrong sign for the test type', () => {
  const { state, client } = open_client()
  const counter = id_of(client, 0x160)
  const alarm = id_of(client, 0x161)
  create_counter(state, client, counter, 0)
  create_alarm(state, client, alarm, { counter, value: 1, delta: 1 })
  const out = sync_request(state, client, SYNC.ChangeAlarm, [
    ...u32(alarm), ...u32(SYNC_CHANGE_ALARM.Delta), ...i64(-1),
  ])
  is_error(out, ERROR.Match)
})

await test('DestroyAlarm announces the destroyed state', () => {
  const { state, client } = open_client()
  const counter = id_of(client, 0x170)
  const alarm = id_of(client, 0x171)
  create_counter(state, client, counter, 0)
  create_alarm(state, client, alarm, { counter, value: 10, delta: 0 })
  const out = sync_request(state, client, SYNC.DestroyAlarm, u32(alarm))
  const event = alarm_notify(state, out.bytes)
  assert.equal(event.alarm, alarm, 'the destroyed alarm')
  assert.equal(event.state, SYNC_ALARM_STATE.Destroyed, 'state Destroyed')
  is_error(sync_request(state, client, SYNC.QueryAlarm, u32(alarm)), first_error(state) + SYNC_ERROR.Alarm)
})

await test('destroying a counter deactivates its alarm with a final event', () => {
  const { state, client } = open_client()
  const counter = id_of(client, 0x180)
  const alarm = id_of(client, 0x181)
  create_counter(state, client, counter, 0)
  create_alarm(state, client, alarm, { counter, value: 100, delta: 0 })
  const out = sync_request(state, client, SYNC.DestroyCounter, u32(counter))
  const event = alarm_notify(state, out.bytes)
  assert.equal(event.state, SYNC_ALARM_STATE.Inactive, 'the alarm goes inactive')
  const query = view(sync_request(state, client, SYNC.QueryAlarm, u32(alarm)).bytes)
  assert.equal(query.getUint32(8, true), 0, 'the alarm has no counter')
})

await test('Await has no reply and emits one CounterNotify at the crossing', () => {
  const { state, client } = open_client()
  const counter = id_of(client, 0x190)
  create_counter(state, client, counter, 0)
  const armed = sync_request(state, client, SYNC.Await, await_body([{ counter, value: 3 }]))
  assert.equal(armed, null, 'Await is fire-and-forget')
  assert.equal(change_counter(state, client, counter, 2), null, 'still below the condition')
  const out = change_counter(state, client, counter, 1)
  const event = counter_notify(state, out.bytes)
  assert.equal(event.counter, counter, 'the awaited counter')
  assert.equal(event.waitValue, 3, 'the resolved wait value')
  assert.equal(event.counterValue, 3, 'the value at delivery')
  assert.equal(event.count, 0, 'no further events for this Await')
  assert.equal(event.destroyed, 0, 'the counter is alive')
  assert.equal(change_counter(state, client, counter, 1), null, 'the Await unblocks exactly once')
})

await test('Await delivers immediately when the condition already holds', () => {
  const { state, client } = open_client()
  const counter = id_of(client, 0x1a0)
  create_counter(state, client, counter, 10)
  const out = sync_request(state, client, SYNC.Await, await_body([{ counter, value: 5 }]))
  const event = counter_notify(state, out.bytes)
  assert.equal(event.count, 0, 'the only event')
  assert.equal(event.counterValue, 10, 'current value')
})

await test('Await reports only the conditions that meet their event threshold', () => {
  const { state, client } = open_client()
  const first = id_of(client, 0x1b0)
  const second = id_of(client, 0x1b1)
  create_counter(state, client, first, 0)
  create_counter(state, client, second, 0)
  sync_request(state, client, SYNC.Await, await_body([
    { counter: first, value: 3, threshold: 0 },
    { counter: second, value: 3, threshold: 2 },
  ]))
  const out = change_counter(state, client, first, 3)
  const event = counter_notify(state, out.bytes)
  assert.equal(event.counter, first, 'only the met condition is reported')
  assert.equal(event.count, 0, 'count excludes the unmet condition')
})

await test('destroying an awaited counter reports destroyed=1', () => {
  const { state, client } = open_client()
  const counter = id_of(client, 0x1c0)
  create_counter(state, client, counter, 0)
  sync_request(state, client, SYNC.Await, await_body([{ counter, value: 9 }]))
  const out = sync_request(state, client, SYNC.DestroyCounter, u32(counter))
  const event = counter_notify(state, out.bytes)
  assert.equal(event.destroyed, 1, 'the destroyed flag')
  assert.equal(event.count, 0, 'a single event')
})

await test('Await rejects an empty list and a misaligned body', () => {
  const { state, client } = open_client()
  is_error(sync_request(state, client, SYNC.Await, []), ERROR.Value)
  is_error(sync_request(state, client, SYNC.Await, [1, 2, 3]), ERROR.Length)
})

await test('Await reports BadCounter for an unknown counter', () => {
  const { state, client } = open_client()
  const out = sync_request(state, client, SYNC.Await, await_body([{ counter: id_of(client, 0x1d0), value: 1 }]))
  is_error(out, first_error(state) + SYNC_ERROR.Counter)
})

await test('an absolute alarm on the vblank counter fires on the tick that reaches it', () => {
  const { state, client } = open_client()
  const msc = system_counter(state, 'MSC')
  const alarm = id_of(client, 0x1e0)
  const start = query_counter(state, client, msc.id)
  create_alarm(state, client, alarm, {
    counter: msc.id, valueType: SYNC_VALUE_TYPE.Absolute, value: start + 3,
    testType: SYNC_TEST_TYPE.PositiveComparison, delta: 0, events: 1,
  })
  assert.equal(sync_tick(state, start + 2), null, 'no fire before the target vblank')
  assert.equal(take_output(client), null, 'the tick below the target is silent')
  sync_tick(state, start + 3)
  const out = take_output(client)
  const event = alarm_notify(state, out.bytes)
  assert.equal(event.alarm, alarm, 'the vblank alarm fired')
  assert.equal(event.counterValue, start + 3, 'at the requested vblank')
  sync_tick(state, start + 3)
  assert.equal(take_output(client), null, 'a repeated tick does not refire')
})

await test('QueryCounter on MSC follows the vblank clock', () => {
  const { state, client } = open_client()
  const msc = system_counter(state, 'MSC')
  state.presentClock = { origin: 1000, ust: Date.now() * 1000, period: 8333, real: true }
  const first = query_counter(state, client, msc.id)
  assert.ok(first >= 1000, 'MSC starts at the recorded vblank')
})

await test('fences answer QueryFence with the triggered body byte', () => {
  const { state, client } = open_client()
  const fence = id_of(client, 0x1f0)
  const out = sync_request(state, client, SYNC.CreateFence, [
    ...u32(state.screen.root), ...u32(fence), 0, 0, 0, 0,
  ])
  assert.equal(out, null, 'CreateFence has no reply')
  const query = sync_request(state, client, SYNC.QueryFence, u32(fence))
  assert.equal(query.bytes[8], 0, 'initially untriggered')
  assert.equal(sync_request(state, client, SYNC.TriggerFence, u32(fence)), null, 'TriggerFence is void')
  assert.equal(sync_request(state, client, SYNC.QueryFence, u32(fence)).bytes[8], 1, 'triggered')
  assert.equal(sync_request(state, client, SYNC.ResetFence, u32(fence)), null, 'reset after trigger')
  assert.equal(sync_request(state, client, SYNC.QueryFence, u32(fence)).bytes[8], 0, 'reset to untriggered')
  is_error(sync_request(state, client, SYNC.ResetFence, u32(fence)), ERROR.Match)
})

await test('AwaitFence is a count-less list and completes when any fence is triggered', () => {
  const { state, client } = open_client()
  const first = id_of(client, 0x200)
  const second = id_of(client, 0x201)
  sync_request(state, client, SYNC.CreateFence, [...u32(state.screen.root), ...u32(first), 1, 0, 0, 0])
  sync_request(state, client, SYNC.CreateFence, [...u32(state.screen.root), ...u32(second), 0, 0, 0, 0])
  assert.equal(sync_request(state, client, SYNC.AwaitFence, [...u32(first), ...u32(second)]), null, 'no reply and no pending wait')
  assert.equal(sync_request(state, client, SYNC.AwaitFence, [...u32(second)]), null, 'a wait that only ends on a trigger')
  assert.equal(sync_request(state, client, SYNC.TriggerFence, u32(second)), null, 'trigger releases the wait')
})

await test('GetPriority and SetPriority follow the addressed client', () => {
  const { state, client } = open_client()
  assert.equal(sync_request(state, client, SYNC.SetPriority, [...u32(0), ...u32(7)]), null, 'SetPriority is void')
  const out = sync_request(state, client, SYNC.GetPriority, u32(0))
  assert.equal(view(out.bytes).getInt32(8, true), 7, 'the priority round trips')
  is_error(sync_request(state, client, SYNC.GetPriority, u32(0xdead)), ERROR.Match)
})

await test('QueryAlarm reports the value type the alarm was created with', () => {
  const { state, client } = open_client()
  const counter = id_of(client, 0x230)
  const alarm = id_of(client, 0x231)
  create_counter(state, client, counter, 10)
  create_alarm(state, client, alarm, {
    counter, valueType: SYNC_VALUE_TYPE.Relative, value: 5,
    testType: SYNC_TEST_TYPE.PositiveComparison, delta: 0, events: 2,
  })
  const query = view(sync_request(state, client, SYNC.QueryAlarm, u32(alarm)).bytes)
  assert.equal(query.getUint32(12, true), SYNC_VALUE_TYPE.Relative, 'wait-type survives the relative resolution')
  assert.equal(i64_at(query, 16), 15, 'wait-value is the resolved test value')
  assert.equal(query.getUint8(36), 1, 'a nonzero events mask enables delivery')
})

await test('destroying an unrelated counter leaves an Await blocked', () => {
  const { state, client } = open_client()
  const awaited = id_of(client, 0x240)
  const other = id_of(client, 0x241)
  create_counter(state, client, awaited, 0)
  create_counter(state, client, other, 0)
  sync_request(state, client, SYNC.Await, await_body([{ counter: awaited, value: 2 }]))
  assert.equal(sync_request(state, client, SYNC.DestroyCounter, u32(other)), null, 'an unrelated destroy is silent')
  const out = change_counter(state, client, awaited, 2)
  assert.equal(counter_notify(state, out.bytes).counter, awaited, 'the wait still fires on its own counter')
})

await test('an alarm on a system counter publishes the deadline the loop must wake at', () => {
  const { state, client } = open_client()
  const msc = system_counter(state, 'MSC')
  const alarm = id_of(client, 0x250)
  const now = Date.now()
  seed_vblank(state, 1000, now * 1000)
  assert.equal(state.syncDeadline, undefined, 'no deadline before any SYNC request')
  create_alarm(state, client, alarm, {
    counter: msc.id, valueType: SYNC_VALUE_TYPE.Absolute, value: 1006,
    testType: SYNC_TEST_TYPE.PositiveComparison, delta: 0, events: 1,
  })
  assert.equal(state.syncDeadline, now + 50, 'the vblank that reaches the trigger, in ms')
  sync_request(state, client, SYNC.DestroyAlarm, u32(alarm))
  assert.equal(state.syncDeadline, Infinity, 'a destroyed alarm leaves no wake time')
})

await test('an Await on a system counter keeps the loop awake until the vblank', () => {
  const { state, client } = open_client()
  const msc = system_counter(state, 'MSC')
  const now = Date.now()
  seed_vblank(state, 2000, now * 1000)
  sync_request(state, client, SYNC.Await, await_body([{ counter: msc.id, value: 2012 }]))
  assert.equal(state.syncDeadline, now + 100, 'the awaited vblank becomes the poll deadline')
  sync_tick(state, 2012)
  assert.equal(take_output(client) !== null, true, 'the tick delivers the awaited CounterNotify')
  assert.equal(state.syncDeadline, Infinity, 'a completed Await no longer holds a deadline')
})

const headless_client = async () => {
  const { state, client } = open_client()
  const display = await open_display({ allowHeadless: true, width: 32, height: 32 }, state)
  return { state, client, display }
}

await test('a headless backend sleeps forever when no counter names a deadline', async () => {
  const { state, display } = await headless_client()
  assert.equal(display.poll_timeout(state, Date.now()), Infinity, 'no alarm and no Await means no wake')
})

await test('a headless backend wakes at the alarm vblank and ticks it once', async () => {
  const { state, client, display } = await headless_client()
  const msc = system_counter(state, 'MSC')
  const now = Date.now()
  seed_vblank(state, 4000, now * 1000)
  create_alarm(state, client, id_of(client, 0x260), {
    counter: msc.id, valueType: SYNC_VALUE_TYPE.Absolute, value: 4006,
    testType: SYNC_TEST_TYPE.PositiveComparison, delta: 0, events: 1,
  })
  assert.equal(display.poll_timeout(state, now), 50, 'the poll wakes at the sixth vblank, with no flip to wait for')
  assert.equal(display.poll_timeout(state, now + 60), 0, 'a deadline already past never sleeps')
  state.presentClock = { origin: 4006, ust: now * 1000, period: 8333, real: true }
  await display.drain(state)
  const notify = alarm_notify(state, take_output(client).bytes)
  assert.equal(notify.counterValue, 4006, 'the tick alone delivers the alarm')
  assert.equal(display.poll_timeout(state, Date.now()), Infinity, 'a fired alarm leaves no wake behind')
})

await test('a headless backend ticks an Await on the MSC clock', async () => {
  const { state, client, display } = await headless_client()
  const msc = system_counter(state, 'MSC')
  const now = Date.now()
  seed_vblank(state, 5000, now * 1000)
  sync_request(state, client, SYNC.Await, await_body([{ counter: msc.id, value: 5003 }]))
  assert.equal(display.poll_timeout(state, now), 25, 'the awaited vblank becomes the headless deadline')
  state.presentClock = { origin: 5003, ust: now * 1000, period: 8333, real: true }
  await display.drain(state)
  assert.equal(counter_notify(state, take_output(client).bytes).counterValue, 5003, 'the tick crosses the wait')
  assert.equal(display.poll_timeout(state, Date.now()), Infinity, 'a completed Await sleeps again')
})

await test('a counter with a negative int64 value keeps its wire sign', () => {
  const { state, client } = open_client()
  const counter = id_of(client, 0x210)
  const value = -4294967297
  create_counter(state, client, counter, value)
  assert.equal(query_counter(state, client, counter), value, 'hi word carries the sign')
})

await test('ALL alert fields fit in one request and an unknown mask bit is BadLength', () => {
  const { state, client } = open_client()
  const counter = id_of(client, 0x220)
  const alarm = id_of(client, 0x221)
  create_counter(state, client, counter, 0)
  const out = sync_request(state, client, SYNC.CreateAlarm, [
    ...u32(alarm), ...u32(ALL_ALARM_FIELDS | 1 << 6), ...u32(counter),
  ])
  assert.equal(out.bytes.length, 32, 'an error packet')
  assert.equal(out.bytes[1], ERROR.Length, 'unknown bits cannot be decoded')
})

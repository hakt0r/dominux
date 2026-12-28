// SYNC 3.1 — counter/alarm wire layout, trigger semantics and the Await queue.

import { assert, test } from 'test:runner'
import {
  SYNC,
  SYNC_ALARM_STATE,
  SYNC_CHANGE_ALARM,
  SYNC_ERROR,
  SYNC_TEST_TYPE,
  SYNC_VALUE_TYPE,
} from 'rt:x11/server/protocol/sync.js'
import { ERROR } from 'rt:x11/server/protocol/opcodes.js'
import { open_client, u32 } from './wire.js'
import {
  alarm_notify,
  await_body,
  change_counter,
  counter_notify,
  create_alarm,
  create_counter,
  first_error,
  i64,
  i64_at,
  id_of,
  is_error,
  major,
  query_counter,
  set_counter,
  sync_request,
  system_counter,
  view,
} from './sync-helpers.js'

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
  assert.equal(
    new TextDecoder().decode(first.subarray(24 + 14, 24 + 17)),
    'MSC',
    'second entry follows the padded name',
  )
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
  assert.equal(
    create_alarm(state, client, alarm, {
      counter,
      valueType: SYNC_VALUE_TYPE.Absolute,
      value: 5,
      testType: SYNC_TEST_TYPE.PositiveComparison,
      delta: 0,
      events: 1,
    }),
    null,
    'CreateAlarm has no reply while the trigger is false',
  )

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
    counter,
    valueType: SYNC_VALUE_TYPE.Absolute,
    value: 3,
    testType: SYNC_TEST_TYPE.PositiveComparison,
    delta: 2,
    events: 1,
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
    counter,
    valueType: SYNC_VALUE_TYPE.Relative,
    value: 5,
    testType: SYNC_TEST_TYPE.PositiveComparison,
    delta: 0,
    events: 1,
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
    counter,
    valueType: SYNC_VALUE_TYPE.Absolute,
    value: 3,
    testType: SYNC_TEST_TYPE.PositiveTransition,
    delta: 1,
    events: 1,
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
    ...u32(alarm),
    ...u32(SYNC_CHANGE_ALARM.Value | SYNC_CHANGE_ALARM.TestType),
    ...i64(4),
    ...u32(SYNC_TEST_TYPE.PositiveComparison),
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
    ...u32(alarm),
    ...u32(SYNC_CHANGE_ALARM.Delta),
    ...i64(-1),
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

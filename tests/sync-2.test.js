// SYNC 3.1 — counter/alarm wire layout, trigger semantics and the Await queue.

import { assert, test } from 'test:runner'
import { SYNC, SYNC_ERROR, SYNC_TEST_TYPE, SYNC_VALUE_TYPE } from 'rt:x11/server/protocol/sync.js'
import { ERROR } from 'rt:x11/server/protocol/opcodes.js'
import { sync_tick } from 'rt:x11/server/ext/sync-model.js'
import { take_output } from '../src/server/connection.js'
import { open_client, request, u32 } from './wire.js'
import {
  alarm_notify,
  ALL_ALARM_FIELDS,
  await_body,
  change_counter,
  counter_notify,
  create_alarm,
  create_counter,
  first_error,
  headless_client,
  i64_at,
  id_of,
  is_error,
  query_counter,
  seed_vblank,
  sync_request,
  system_counter,
  view,
} from './sync-helpers.js'

await test('Await reports only the conditions that meet their event threshold', () => {
  const { state, client } = open_client()
  const first = id_of(client, 0x1b0)
  const second = id_of(client, 0x1b1)
  create_counter(state, client, first, 0)
  create_counter(state, client, second, 0)
  sync_request(
    state,
    client,
    SYNC.Await,
    await_body([
      { counter: first, value: 3, threshold: 0 },
      { counter: second, value: 3, threshold: 2 },
    ]),
  )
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
    counter: msc.id,
    valueType: SYNC_VALUE_TYPE.Absolute,
    value: start + 3,
    testType: SYNC_TEST_TYPE.PositiveComparison,
    delta: 0,
    events: 1,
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
    ...u32(state.screen.root),
    ...u32(fence),
    0,
    0,
    0,
    0,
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
  assert.equal(
    sync_request(state, client, SYNC.AwaitFence, [...u32(first), ...u32(second)]),
    null,
    'no reply and no pending wait',
  )
  assert.equal(
    sync_request(state, client, SYNC.AwaitFence, [...u32(second)]),
    null,
    'a wait that only ends on a trigger',
  )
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
    counter,
    valueType: SYNC_VALUE_TYPE.Relative,
    value: 5,
    testType: SYNC_TEST_TYPE.PositiveComparison,
    delta: 0,
    events: 2,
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
    counter: msc.id,
    valueType: SYNC_VALUE_TYPE.Absolute,
    value: 1006,
    testType: SYNC_TEST_TYPE.PositiveComparison,
    delta: 0,
    events: 1,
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
    counter: msc.id,
    valueType: SYNC_VALUE_TYPE.Absolute,
    value: 4006,
    testType: SYNC_TEST_TYPE.PositiveComparison,
    delta: 0,
    events: 1,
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
    ...u32(alarm),
    ...u32(ALL_ALARM_FIELDS | 1 << 6),
    ...u32(counter),
  ])
  assert.equal(out.bytes.length, 32, 'an error packet')
  assert.equal(out.bytes[1], ERROR.Length, 'unknown bits cannot be decoded')
})

// SYNC 3.1 — counters, alarms, fences and the Await waitset.

import { SYNC, SYNC_ERROR, SYNC_CHANGE_ALARM } from '../protocol/sync.js'

const TWO32 = 4294967296

export const extension = {
  name: 'SYNC',
  handle(ctx) {
    const r = ctx.req.r
    switch (ctx.req.data) {
      case SYNC.Initialize: return query_version(ctx)
      case SYNC.ListSystemCounters: return list_counters(ctx)
      case SYNC.CreateCounter: return create_counter(ctx, r)
      case SYNC.SetCounter: return set_counter(ctx, r)
      case SYNC.ChangeCounter: return change_counter(ctx, r)
      case SYNC.QueryCounter: return query_counter(ctx, r)
      case SYNC.DestroyCounter: return destroy_counter(ctx, r)
      case SYNC.Await: return await_counter(ctx, r)
      case SYNC.CreateAlarm: return create_alarm(ctx, r)
      case SYNC.ChangeAlarm: return change_alarm(ctx, r)
      case SYNC.QueryAlarm: return query_alarm(ctx, r)
      case SYNC.DestroyAlarm: return destroy_alarm(ctx, r)
      case SYNC.SetPriority: return set_priority(ctx, r)
      case SYNC.GetPriority: return get_priority(ctx, r)
      case SYNC.CreateFence: return create_fence(ctx, r)
      case SYNC.TriggerFence: return trigger_fence(ctx, r, true)
      case SYNC.ResetFence: return trigger_fence(ctx, r, false)
      case SYNC.DestroyFence: return destroy_fence(ctx, r)
      case SYNC.QueryFence: return query_fence(ctx, r)
      case SYNC.AwaitFence: return await_fence(ctx, r)
      default: return ctx.bad()
    }
  },
}

const query_version = (ctx) => {
  const [major, minor] = ctx.extension.version
  return ctx.reply(0, (w) => { w.u8(major); w.u8(minor) })
}

const table = (state, name) => state[name] ?? (state[name] = new Map())

const read_i64 = (r) => r.u32() + r.u32() * TWO32

const write_i64 = (w, value) => w.u32(value % TWO32).u32(Math.floor(value / TWO32))

const list_counters = (ctx) => {
  const counters = [...table(ctx.state, 'syncCounters').values()]
  return ctx.reply(0, (w) => {
    w.u32(counters.length).pad(20)
    for (const counter of counters) {
      w.u32(counter.id).u32(1).u16(counter.name.length).u16(0)
      w.string8(counter.name)
      w.align()
    }
  })
}

const create_counter = (ctx, r) => {
  const id = r.u32()
  const value = read_i64(r)
  const counters = table(ctx.state, 'syncCounters')
  if (ctx.state.resources.has(id)) return ctx.error(14, id)
  const record = { type: 'counter', id, owner: ctx.client.id, value, nEvents: 0, name: `COUNTER-${id}` }
  counters.set(id, record)
  ctx.state.resources.set(id, record)
  return null
}

const counter_of = (ctx, id) => ctx.res(id, 'counter')

const set_counter = (ctx, r) => {
  const id = r.u32()
  const value = read_i64(r)
  const counter = counter_of(ctx, id)
  if (counter === null) return ctx.error(SYNC_ERROR.Counter, id)
  counter.value = value
  return null
}

const change_counter = (ctx, r) => {
  const id = r.u32()
  const amount = read_i64(r)
  const counter = counter_of(ctx, id)
  if (counter === null) return ctx.error(SYNC_ERROR.Counter, id)
  counter.value += amount
  return null
}

const query_counter = (ctx, r) => {
  const id = r.u32()
  const counter = counter_of(ctx, id)
  if (counter === null) return ctx.error(SYNC_ERROR.Counter, id)
  return ctx.reply(0, (w) => write_i64(w, counter.value))
}

const destroy_counter = (ctx, r) => {
  const id = r.u32()
  if (counter_of(ctx, id) === null) return ctx.error(SYNC_ERROR.Counter, id)
  table(ctx.state, 'syncCounters').delete(id)
  ctx.state.resources.delete(id)
  return null
}

const satisfied = (counter, target, testType) =>
  testType === 3 || testType === 1 ? counter.value <= target : counter.value >= target

const await_counter = (ctx, r) => {
  const id = r.u32()
  r.u8()
  const target = read_i64(r)
  const testType = r.u8()
  r.skip(2)
  r.u32()
  const counter = counter_of(ctx, id)
  if (counter === null) return ctx.error(SYNC_ERROR.Counter, id)
  if (satisfied(counter, target, testType)) return ctx.reply(1)
  ctx.state.syncWaiters ??= []
  ctx.state.syncWaiters.push({ client: ctx.client, counter: id, target, testType })
  return null
}

const create_alarm = (ctx, r) => {
  const id = r.u32()
  const counter = r.u32()
  const valueType = r.u8()
  r.skip(3)
  const value = read_i64(r)
  const testType = r.u8()
  r.skip(3)
  const delta = read_i64(r)
  const events = r.u32()
  if (ctx.state.resources.has(id)) return ctx.error(14, id)
  const record = { type: 'alarm', id, owner: ctx.client.id, counter, valueType, value, testType, delta, events }
  table(ctx.state, 'syncAlarms').set(id, record)
  ctx.state.resources.set(id, record)
  return null
}

const change_alarm = (ctx, r) => {
  const id = r.u32()
  const mask = r.u32()
  const alarm = ctx.res(id, 'alarm')
  if (alarm === null) return ctx.error(SYNC_ERROR.Alarm, id)
  if (mask & SYNC_CHANGE_ALARM.Counter) alarm.counter = r.u32()
  if (mask & SYNC_CHANGE_ALARM.ValueType) { alarm.valueType = r.u8(); r.skip(3) }
  if (mask & SYNC_CHANGE_ALARM.Value) alarm.value = read_i64(r)
  if (mask & SYNC_CHANGE_ALARM.TestType) { alarm.testType = r.u8(); r.skip(3) }
  if (mask & SYNC_CHANGE_ALARM.Delta) alarm.delta = read_i64(r)
  if (mask & SYNC_CHANGE_ALARM.Events) alarm.events = r.u32()
  return null
}

const query_alarm = (ctx, r) => {
  const id = r.u32()
  if (ctx.res(id, 'alarm') === null) return ctx.error(SYNC_ERROR.Alarm, id)
  return ctx.reply(0, (w) => w.pad(32))
}

const destroy_alarm = (ctx, r) => {
  const id = r.u32()
  if (ctx.res(id, 'alarm') === null) return ctx.error(SYNC_ERROR.Alarm, id)
  table(ctx.state, 'syncAlarms').delete(id)
  ctx.state.resources.delete(id)
  return null
}

const set_priority = (ctx, r) => {
  const id = r.u32()
  ctx.state.syncPriorities ??= new Map()
  ctx.state.syncPriorities.set(id, r.i32())
  return null
}

const get_priority = (ctx, r) => {
  const id = r.u32()
  return ctx.reply(0, (w) => w.u32(ctx.state.syncPriorities?.get(id) ?? 0))
}

const create_fence = (ctx, r) => {
  r.u32()
  const id = r.u32()
  const triggered = r.u8() !== 0
  if (ctx.state.resources.has(id)) return ctx.error(14, id)
  const record = { type: 'fence', id, owner: ctx.client.id, triggered }
  table(ctx.state, 'syncFences').set(id, record)
  ctx.state.resources.set(id, record)
  return null
}

const trigger_fence = (ctx, r, triggered) => {
  const id = r.u32()
  const fence = ctx.res(id, 'fence')
  if (fence === null) return ctx.error(SYNC_ERROR.Fence, id)
  fence.triggered = triggered
  return ctx.empty(0)
}

const destroy_fence = (ctx, r) => {
  const id = r.u32()
  if (ctx.res(id, 'fence') === null) return ctx.error(SYNC_ERROR.Fence, id)
  table(ctx.state, 'syncFences').delete(id)
  ctx.state.resources.delete(id)
  return null
}

const query_fence = (ctx, r) => {
  const id = r.u32()
  const fence = ctx.res(id, 'fence')
  if (fence === null) return ctx.error(SYNC_ERROR.Fence, id)
  return ctx.reply(fence.triggered ? 1 : 0)
}

const await_fence = (ctx, r) => {
  const count = r.u32()
  const ids = []
  for (let i = 0; i < count; i++) ids.push(r.u32())
  const fences = ids.map((id) => ctx.res(id, 'fence'))
  if (fences.every((fence) => fence !== null && fence.triggered)) return ctx.empty(0)
  ctx.state.syncWaiters ??= []
  ctx.state.syncWaiters.push({ client: ctx.client, fences: ids })
  return null
}

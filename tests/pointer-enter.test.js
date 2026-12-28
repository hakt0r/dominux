// pointer-enter — core EnterNotify/LeaveNotify and XI2 crossing semantics for
// ancestor, descendant and sibling transitions, plus focus and event order.

import { assert, test } from 'test:runner'
import { EVENT, NOTIFY_DETAIL, NOTIFY_MODE } from 'rt:x11/server/protocol/opcodes.js'
import { motion } from '../src/server/input.js'
import { add_window, core_crossings, observer, place, select, tree } from './pointer-enter-helpers.js'

await test('moving from a parent into its child emits Leave Inferior then Enter Ancestor', () => {
  const { state, root, parent, child } = tree()
  place(state, 105, 105)
  const seen = observer(state)
  select(seen, parent)
  select(seen, child)

  motion(state, 120, 130)
  assert.deepEqual(core_crossings(seen), [
    {
      type: EVENT.LeaveNotify,
      detail: NOTIFY_DETAIL.Inferior,
      root: root.id,
      event: parent.id,
      child: child.id,
      rootX: 120,
      rootY: 130,
      eventX: 20,
      eventY: 30,
      state: 0,
      mode: NOTIFY_MODE.Normal,
      sameScreen: true,
      focus: false,
    },
    {
      type: EVENT.EnterNotify,
      detail: NOTIFY_DETAIL.Ancestor,
      root: root.id,
      event: child.id,
      child: 0,
      rootX: 120,
      rootY: 130,
      eventX: 10,
      eventY: 10,
      state: 0,
      mode: NOTIFY_MODE.Normal,
      sameScreen: true,
      focus: true,
    },
  ], 'parent loses the pointer with child set, child gains it with Ancestor')
})

await test('moving from a child back to its parent is the inverse crossing', () => {
  const { state, root, parent, child } = tree()
  place(state, 120, 130)
  const seen = observer(state)
  select(seen, parent)
  select(seen, child)

  motion(state, 105, 105)
  assert.deepEqual(core_crossings(seen), [
    {
      type: EVENT.LeaveNotify,
      detail: NOTIFY_DETAIL.Ancestor,
      root: root.id,
      event: child.id,
      child: 0,
      rootX: 105,
      rootY: 105,
      eventX: -5,
      eventY: -15,
      state: 0,
      mode: NOTIFY_MODE.Normal,
      sameScreen: true,
      focus: true,
    },
    {
      type: EVENT.EnterNotify,
      detail: NOTIFY_DETAIL.Inferior,
      root: root.id,
      event: parent.id,
      child: 0,
      rootX: 105,
      rootY: 105,
      eventX: 5,
      eventY: 5,
      state: 0,
      mode: NOTIFY_MODE.Normal,
      sameScreen: true,
      focus: true,
    },
  ], 'child leaves as Ancestor, parent enters as Inferior')
})

await test('moving between siblings gives Nonlinear crossings with no parent events', () => {
  const { state, client, parent } = tree()
  const left = add_window(state, client, parent, client.base | 0x102, { x: 10, y: 10, width: 50, height: 50 })
  const right = add_window(state, client, parent, client.base | 0x103, { x: 100, y: 10, width: 50, height: 50 })
  place(state, 120, 120)
  const seen = observer(state)
  select(seen, parent)
  select(seen, left)
  select(seen, right)

  motion(state, 210, 125)
  const events = core_crossings(seen)
  assert.equal(events.length, 2, 'only the two siblings cross')
  assert.equal(events[0].type, EVENT.LeaveNotify, 'the old sibling leaves first')
  assert.equal(events[0].event, left.id, 'the leave is on the old sibling')
  assert.equal(events[0].detail, NOTIFY_DETAIL.Nonlinear, 'sibling leave is Nonlinear')
  assert.equal(events[0].child, 0, 'sibling leave has no child')
  assert.equal(events[1].type, EVENT.EnterNotify, 'the new sibling enters second')
  assert.equal(events[1].event, right.id, 'the enter is on the new sibling')
  assert.equal(events[1].detail, NOTIFY_DETAIL.Nonlinear, 'sibling enter is Nonlinear')
  assert.equal(events[1].child, 0, 'sibling enter has no child')
  assert.ok(events.every((event) => event.event !== parent.id), 'the common parent sees nothing')
})

await test('intermediate windows receive Virtual events in order', () => {
  const { state, client, root } = tree()
  const grand = add_window(state, client, root, client.base | 0x110, { x: 50, y: 50, width: 400, height: 300 })
  const middle = add_window(state, client, grand, client.base | 0x111, { x: 20, y: 20, width: 200, height: 150 })
  const leaf = add_window(state, client, middle, client.base | 0x112, { x: 10, y: 10, width: 80, height: 60 })
  place(state, 55, 55)
  const seen = observer(state)
  select(seen, grand)
  select(seen, middle)
  select(seen, leaf)

  motion(state, 90, 90)
  const down = core_crossings(seen)
  assert.deepEqual(down.map((event) => [event.type, event.event, event.detail, event.child]), [
    [EVENT.LeaveNotify, grand.id, NOTIFY_DETAIL.Inferior, middle.id],
    [EVENT.EnterNotify, middle.id, NOTIFY_DETAIL.Virtual, leaf.id],
    [EVENT.EnterNotify, leaf.id, NOTIFY_DETAIL.Ancestor, 0],
  ], 'the middle window gets Virtual with child set to the leaf')

  motion(state, 55, 55)
  const up = core_crossings(seen)
  assert.deepEqual(up.map((event) => [event.type, event.event, event.detail, event.child]), [
    [EVENT.LeaveNotify, leaf.id, NOTIFY_DETAIL.Ancestor, 0],
    [EVENT.LeaveNotify, middle.id, NOTIFY_DETAIL.Virtual, leaf.id],
    [EVENT.EnterNotify, grand.id, NOTIFY_DETAIL.Inferior, 0],
  ], 'climbing back leaves virtual ancestors with their old child')
})

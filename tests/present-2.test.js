// present — the pixmap copy into the window and its complete/idle events.

import { assert, test } from 'test:runner'
import { PRESENT } from 'rt:x11/server/protocol/present.js'
import { CORE } from 'rt:x11/server/protocol/opcodes.js'
import { create_client, receive, take_output } from '../src/server/connection.js'
import { free_resource } from 'rt:x11/server/resources.js'
import { current_msc } from '../src/backend/vblank.js'
import { request, setup_request } from './wire.js'
import {
  add_window,
  complete_at,
  configure_body,
  CONFIGURE_HEIGHT,
  CONFIGURE_WIDTH,
  CONFIGURE_X,
  CONFIGURE_Y,
  deliver,
  import_pixmap,
  is_complete,
  is_configure,
  is_idle,
  major,
  MASK_ALL,
  MASK_COMPLETE,
  MASK_CONFIGURE,
  open,
  present,
  present_body,
  present_timed_body,
  pump,
  select_body,
  select_input,
  send_present,
  settle,
  shim,
  view,
} from './present-helpers.js'

if (shim !== null) {
  await test('Async bypasses the vblank target', async () => {
    const { state, client } = open()
    const window = add_window(state, client, client.base | 0x230, 4, 4)
    const pixmap = client.base | 0x231
    await select_input(state, client, client.base | 0x232, window.id, MASK_COMPLETE)
    await import_pixmap(state, client, shim, pixmap, window.id, Uint8Array.from([1, 2, 3, 4]), 1, 1)
    const target = current_msc(state, Date.now() * 1000) + 10
    const output = await present(state, client, present_timed_body(window.id, pixmap, 3, 1, target, 0, 0))
    assert.ok(output !== null, 'the async completion arrives without waiting for the target')
    assert.ok(complete_at(output.bytes, 0).msc < target, 'it did not wait for the requested vblank')
    free_resource(state, pixmap)
  })

  await test('a flip reports Flip and defers Idle until the CRTC moves off the pixmap', async () => {
    const { state, client } = open()
    const window = add_window(state, client, client.base | 0x240, 2, 2)
    const pixmap = client.base | 0x241
    const eid = client.base | 0x242
    state.resources.set(pixmap, { type: 'pixmap', id: pixmap, owner: client.id, width: 2, height: 2, depth: 24 })
    await select_input(state, client, eid, window.id, MASK_ALL)
    state.backend.presentDirect = async () => true
    state.backend.direct = { pixmap, window: window.id }
    state.backend.directPending = false
    const output = await present(state, client, present_body(window.id, pixmap, 41))
    assert.equal(output.bytes.length, 40, 'Complete only, the pixmap is still scanned out')
    is_complete(output.bytes, 0, major(state, 'PRESENT'), eid, window.id, 41, 0, 1)
    state.backend.direct = { pixmap: client.base | 0x243, window: window.id }
    await pump(state)
    const idle = take_output(client)
    assert.equal(idle.bytes.length, 32, 'Idle after the flip away')
    is_idle(idle.bytes, 0, major(state, 'PRESENT'), eid, window.id, 41, pixmap, 0)
  })

  await test('a flip completion waits for the page flip to complete', async () => {
    const { state, client } = open()
    const window = add_window(state, client, client.base | 0x260, 2, 2)
    const pixmap = client.base | 0x261
    const eid = client.base | 0x262
    state.resources.set(pixmap, { type: 'pixmap', id: pixmap, owner: client.id, width: 2, height: 2, depth: 24 })
    await select_input(state, client, eid, window.id, MASK_ALL)
    state.backend.presentDirect = async () => true
    state.backend.direct = { pixmap, window: window.id }
    state.backend.directPending = true
    const waiting = await present(state, client, present_body(window.id, pixmap, 61))
    assert.equal(waiting, null, 'nothing is reported before the kernel flip event')
    state.backend.direct = { pixmap: client.base | 0x263, window: window.id }
    state.backend.directPending = false
    state.frame = 500
    await pump(state)
    const done = take_output(client)
    assert.equal(done.bytes.length, 72, 'Complete then Idle once the CRTC moved off the pixmap')
    is_complete(done.bytes, 0, major(state, 'PRESENT'), eid, window.id, 61, 0, 1)
    assert.equal(complete_at(done.bytes, 0).msc, 500, 'the completion uses the flipped frame')
    is_idle(done.bytes, 40, major(state, 'PRESENT'), eid, window.id, 61, pixmap, 0)
  })

  await test('PresentOptionCopy keeps the copy path', async () => {
    const { state, client } = open()
    const window = add_window(state, client, client.base | 0x250, 2, 2)
    const pixmap = client.base | 0x251
    const eid = client.base | 0x252
    state.resources.set(pixmap, { type: 'pixmap', id: pixmap, owner: client.id, width: 2, height: 2, depth: 24 })
    await select_input(state, client, eid, window.id, MASK_ALL)
    let attempted = false
    state.backend.presentDirect = async () => {
      attempted = true
      return true
    }
    const output = await present(state, client, present_timed_body(window.id, pixmap, 51, 2, 0, 0, 0))
    assert.equal(attempted, false, 'direct scanout was not attempted')
    is_complete(output.bytes, 0, major(state, 'PRESENT'), eid, window.id, 51, 0, 0)
    assert.equal(output.bytes.length, 72, 'Complete and Idle')
  })

  await test('a present whose window was destroyed is dropped and releases its idle fence', async () => {
    const { state, client } = open()
    const window = add_window(state, client, client.base | 0x270, 2, 2)
    const pixmap = client.base | 0x271
    const fence = client.base | 0x272
    state.resources.set(pixmap, { type: 'pixmap', id: pixmap, owner: client.id, width: 2, height: 2, depth: 24 })
    state.resources.set(fence, { type: 'fence', id: fence, owner: client.id, triggered: false })
    await select_input(state, client, client.base | 0x273, window.id, MASK_ALL)
    const messages = []
    const original = console.error
    console.error = (...args) => messages.push(args.map(String).join(' '))
    try {
      send_present(state, client, present_body(window.id, pixmap, 88, fence))
      state.resources.delete(window.id)
      await settle()
      await pump(state)
    } finally {
      console.error = original
    }
    assert.equal(messages.some((line) => line.includes('present failed')), false, 'no copy error is logged')
    assert.equal(state.resources.get(fence).triggered, true, 'the idle fence is released')
    assert.equal(take_output(client), null, 'no event is sent for a destroyed window')
  })

  await test('a present whose pixmap was destroyed completes without a copy error', async () => {
    const { state, client } = open()
    const window = add_window(state, client, client.base | 0x280, 2, 2)
    const pixmap = client.base | 0x281
    const eid = client.base | 0x282
    const fence = client.base | 0x283
    state.resources.set(pixmap, { type: 'pixmap', id: pixmap, owner: client.id, width: 2, height: 2, depth: 24 })
    state.resources.set(fence, { type: 'fence', id: fence, owner: client.id, triggered: false })
    await select_input(state, client, eid, window.id, MASK_COMPLETE)
    const messages = []
    const original = console.error
    console.error = (...args) => messages.push(args.map(String).join(' '))
    try {
      send_present(state, client, present_body(window.id, pixmap, 89, fence))
      state.resources.delete(pixmap)
      await settle()
      await pump(state)
    } finally {
      console.error = original
    }
    assert.equal(messages.some((line) => line.includes('present failed')), false, 'no copy error is logged')
    assert.equal(state.resources.get(fence).triggered, true, 'the idle fence is released')
    const done = take_output(client)
    assert.equal(done.bytes.length, 40, 'the live window still receives Complete')
    is_complete(done.bytes, 0, major(state, 'PRESENT'), eid, window.id, 89, 0, 0)
  })

  await test('a direct present queued behind an in-flight flip waits for its own flip', async () => {
    const { state, client } = open()
    const window = add_window(state, client, client.base | 0x2a0, 2, 2)
    const pixmap = client.base | 0x2a1
    const eid = client.base | 0x2a2
    state.resources.set(pixmap, { type: 'pixmap', id: pixmap, owner: client.id, width: 2, height: 2, depth: 24 })
    await select_input(state, client, eid, window.id, MASK_COMPLETE)
    let captured = null
    state.backend.flipPending = true
    state.backend.presentDirect = async (target, win, pmp, record) => {
      captured = record
      return true
    }
    send_present(state, client, present_body(window.id, pixmap, 62, 0))
    await settle()
    await pump(state)
    assert.ok(captured !== null, 'the direct present was queued')
    assert.equal(take_output(client), null, 'it does not complete while the earlier flip is pending')
    assert.equal(state.presentFlips.length, 1, 'the direct completion waits for its own flip')
    state.backend.flipPending = false
    state.backend.direct = { pixmap, window: window.id, record: captured }
    state.backend.directPending = true
    await pump(state)
    assert.equal(take_output(client), null, 'it waits for the kernel flip that carries it')
    state.directFlipDone(state, captured, 88, 88000)
    await settle()
    const done = take_output(client)
    assert.ok(done !== null, 'the direct flip completes the present')
    is_complete(done.bytes, 0, major(state, 'PRESENT'), eid, window.id, 62, 0, 1)
    assert.equal(complete_at(done.bytes, 0).msc, 88, 'the completion names the direct flip')
  })

  await test('a direct present completes on the flip event that carried it', async () => {
    const { state, client } = open()
    const window = add_window(state, client, client.base | 0x290, 2, 2)
    const pixmap = client.base | 0x291
    const eid = client.base | 0x292
    state.resources.set(pixmap, { type: 'pixmap', id: pixmap, owner: client.id, width: 2, height: 2, depth: 24 })
    await select_input(state, client, eid, window.id, MASK_COMPLETE)
    state.backend.presentDirect = async (target, win, pmp, record) => {
      target.backend.direct = { pixmap: pmp.id, window: win.id, record }
      target.backend.directPending = true
      return true
    }
    send_present(state, client, present_body(window.id, pixmap, 61, 0))
    await settle()
    await pump(state)
    assert.equal(state.presentFlips.length, 1, 'the direct present waits for its flip')
    assert.equal(take_output(client), null, 'nothing is reported before the flip')
    const record = state.presentFlips[0].record
    state.directFlipDone(state, record, 77, 77000)
    await settle()
    const done = take_output(client)
    is_complete(done.bytes, 0, major(state, 'PRESENT'), eid, window.id, 61, 0, 1)
    assert.equal(complete_at(done.bytes, 0).msc, 77, 'the completion names the flipped MSC')
    assert.equal(state.presentFlips.length, 0, 'the direct present queue is drained')
  })
}

await test('ConfigureWindow emits a Present ConfigureNotify to a selecting client', async () => {
  const { state, client } = open()
  const window = add_window(state, client, client.base | 0x1a0, 4, 4)
  const eid = client.base | 0x1a1
  await select_input(state, client, eid, window.id, MASK_CONFIGURE)
  const mask = CONFIGURE_X | CONFIGURE_Y | CONFIGURE_WIDTH | CONFIGURE_HEIGHT
  const output = await deliver(
    state,
    client,
    request(CORE.ConfigureWindow, 0, configure_body(window.id, mask, [7, 9, 20, 10])),
  )
  assert.equal(output.bytes.length, 40, 'one 40-byte ConfigureNotify')
  assert.equal(view(output.bytes).getUint16(2, true), client.sequence & 0xffff, 'sequence')
  is_configure(output.bytes, 0, major(state, 'PRESENT'), eid, window.id, 7, 9, 20, 10)
})

await test('ConfigureNotify is not sent to a CompleteNotify-only client', async () => {
  const { state, client } = open()
  const window = add_window(state, client, client.base | 0x1b0, 4, 4)
  const other = create_client(state, 0, 'other')
  receive(state, other, setup_request())
  take_output(other)
  await deliver(
    state,
    other,
    request(major(state, 'PRESENT'), PRESENT.SelectInput, select_body(other.base | 0x1b1, window.id, MASK_COMPLETE)),
  )
  const mask = CONFIGURE_WIDTH | CONFIGURE_HEIGHT
  const output = await deliver(
    state,
    client,
    request(CORE.ConfigureWindow, 0, configure_body(window.id, mask, [12, 8])),
  )
  assert.equal(output, null, 'the CompleteNotify-only client got no ConfigureNotify')
})

await test('ConfigureNotify carries the parent-relative position', async () => {
  const { state, client } = open()
  const parent = add_window(state, client, client.base | 0x1c0, 100, 100)
  parent.x = 50
  parent.y = 60
  const window = add_window(state, client, client.base | 0x1c1, 4, 4, parent.id)
  const eid = client.base | 0x1c2
  await select_input(state, client, eid, window.id, MASK_CONFIGURE)
  const mask = CONFIGURE_X | CONFIGURE_Y | CONFIGURE_WIDTH | CONFIGURE_HEIGHT
  const output = await deliver(
    state,
    client,
    request(CORE.ConfigureWindow, 0, configure_body(window.id, mask, [7, 9, 140, 90])),
  )
  assert.equal(output.bytes.length, 40, 'one 40-byte ConfigureNotify')
  is_configure(output.bytes, 0, major(state, 'PRESENT'), eid, window.id, 7, 9, 140, 90)
})

await test('a no-op ConfigureWindow emits no ConfigureNotify', async () => {
  const { state, client } = open()
  const window = add_window(state, client, client.base | 0x1d0, 4, 4)
  const eid = client.base | 0x1d1
  await select_input(state, client, eid, window.id, MASK_CONFIGURE)
  const mask = CONFIGURE_WIDTH | CONFIGURE_HEIGHT
  const output = await deliver(state, client, request(CORE.ConfigureWindow, 0, configure_body(window.id, mask, [4, 4])))
  assert.equal(output, null, 'nothing changed, so no event')
})

await test('a closed client selector gets no ConfigureNotify and does not crash', async () => {
  const { state, client } = open()
  const window = add_window(state, client, client.base | 0x1e0, 4, 4)
  const other = create_client(state, 0, 'other')
  receive(state, other, setup_request())
  take_output(other)
  await deliver(
    state,
    other,
    request(major(state, 'PRESENT'), PRESENT.SelectInput, select_body(other.base | 0x1e1, window.id, MASK_CONFIGURE)),
  )
  other.closed = true
  const mask = CONFIGURE_WIDTH | CONFIGURE_HEIGHT
  const output = await deliver(
    state,
    client,
    request(CORE.ConfigureWindow, 0, configure_body(window.id, mask, [12, 8])),
  )
  assert.equal(output, null, 'the owner selected nothing')
  assert.equal(take_output(other), null, 'the closed selector received nothing')
})

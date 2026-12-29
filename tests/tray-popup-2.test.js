// tray-popup — the JS half of the WebKit popup: message parsing, the native
// adapter's sequencing and the registry⇄popup host. A fake native stands in for
// libdominux.so, so this file never loads the shim or touches X11.

import { assert, test } from 'test:runner'
import { create_popup, parse_message } from '../src/tray/popup.js'
import { create_host } from '../src/tray/host.js'
import { menu } from '../src/tray/provider.js'
import { create_registry } from '../src/tray/registry.js'
import {
  fake_native,
  host_fixture,
  kinds,
  last_call,
  net_provider,
  open_call,
  open_popup,
  with_frames,
} from './tray-popup-helpers.js'

test('dismiss closes the popup and further polls are quiet', async () => {
  const { native, host } = host_fixture()
  await host.open('net', 40, 24)
  native.inbox.push('{"type":"dismiss"}')
  assert.deepEqual(await host.poll(), { type: 'dismiss' })
  assert.equal(host.open_id, null)
  assert.equal(kinds(native).filter((kind) => kind === 'close').length, 1)
  assert.equal(await host.poll(), null)
})

test('the close button action dismisses like a dismiss message', async () => {
  const { native, host } = host_fixture()
  await host.open('net', 40, 24)
  native.inbox.push('{"type":"action","action":"__dismiss"}')
  await host.poll()
  assert.equal(host.open_id, null)
  assert.ok(kinds(native).includes('close'))
})

test('a size message keeps the geometry the window was opened at', async () => {
  const { native, host } = host_fixture()
  await host.open('net', 40, 24)
  const opened = open_call(native)
  native.inbox.push('{"type":"size","width":320,"height":180}')
  await host.poll()
  assert.deepEqual(last_call(native), ['move', opened[2], opened[3], opened[4], opened[5]])
})

test('an unknown provider closes whatever is open', async () => {
  const { native, host } = host_fixture()
  await host.open('net', 40, 24)
  assert.equal(await host.open('ghost', 40, 24), null)
  assert.equal(host.open_id, null)
  assert.deepEqual(kinds(native).filter((kind) => kind !== 'prefetch'), ['open', 'close'])
})

test('host.poll never throws when the page or the native queue fails', async () => {
  const native = {
    ...fake_native(),
    poll: async () => {
      throw new Error('ring gone')
    },
  }
  const registry = create_registry([net_provider([])])
  const host = create_host({ registry, popup: create_popup({ native }) })
  await host.open('net', 0, 24)
  assert.equal(await host.poll(), null)
  assert.equal(host.open_id, 'net')

  native.inbox.push('garbage')
  native.poll = async () => native.inbox.shift() ?? null
  assert.equal(await host.poll(), null)
})

test('parse_message survives truncated and whitespace-only payloads', () => {
  assert.equal(parse_message('{"type":"size"'), null)
  assert.equal(parse_message('   '), null)
  assert.equal(parse_message(null), null)
  assert.deepEqual(parse_message('{"type":"key","text":"a"}'), { type: 'key', text: 'a' })
})

test('a reopen after close reuses the same native instance', async () => {
  const native = fake_native()
  const popup = create_popup({ native })
  const first = await popup.open({ document: 'resident', x: 0, y: 24, width: 300, height: 100 })
  assert.equal(await first.close(), true)
  const second = await popup.open({ document: 'resident', x: 0, y: 24, width: 300, height: 100 })
  assert.ok(second !== null)
  assert.deepEqual(kinds(native), ['open', 'close', 'open'])
})

test('the message queue still parses across a hidden close and reopen', async () => {
  const native = fake_native()
  const popup = create_popup({ native })
  const first = await popup.open({ document: 'a', x: 0, y: 24, width: 300, height: 100 })
  native.inbox.push('{"type":"dismiss"}')
  assert.deepEqual(await first.poll(), { type: 'dismiss' })
  await first.close()
  const second = await popup.open({ document: 'b', x: 0, y: 24, width: 300, height: 100 })
  native.inbox.push('{"type":"action","action":"up"}')
  assert.deepEqual(await second.poll(), { type: 'action', action: 'up' })
})

test('a hidden close only forwards close once and quiets the handle', async () => {
  const native = fake_native()
  const handle = await open_popup(native)
  assert.equal(await handle.close(), true)
  assert.equal(await handle.close(), true)
  assert.equal(kinds(native).filter((kind) => kind === 'close').length, 1)
  assert.equal(await handle.alive(), false)
  assert.equal(await handle.update('later'), false)
})

test('a frame message is presented through the GPU path and still reaches the host', async () => {
  const { native, frames, popup } = with_frames(fake_native())
  const handle = await popup.open({ document: 'a', x: 0, y: 24, width: 300, height: 100 })
  assert.equal(frames.resets, 1)
  await handle.move({ x: 0, y: 24, width: 4, height: 3 })
  native.inbox.push('{"type":"frame","seq":3,"window":42,"width":4,"height":3,"stride":16,"depth":32}')
  const message = await handle.poll()
  assert.equal(message.type, 'frame')
  assert.equal(frames.seen.length, 1)
  assert.equal(frames.seen[0].window, 42)
})

test('a frame is presented before the window is asked to map', async () => {
  const { native, order, popup } = with_frames(fake_native())
  const handle = await popup.open({ document: 'a', x: 0, y: 24, width: 300, height: 100 })
  await handle.move({ x: 0, y: 24, width: 4, height: 3 })
  native.inbox.push('{"type":"frame","seq":3,"window":42,"width":4,"height":3,"stride":16,"depth":32}')
  await handle.poll()
  assert.deepEqual(order, ['present', 'show'])
})

test('a frame laid out at another size never reaches the screen', async () => {
  const { native, frames, popup } = with_frames(fake_native())
  const handle = await popup.open({ document: 'a', x: 0, y: 24, width: 300, height: 100 })
  await handle.move({ x: 0, y: 24, width: 4, height: 3 })
  native.inbox.push('{"type":"frame","seq":3,"window":42,"width":4,"height":9,"stride":16,"depth":32}')
  await handle.poll()
  assert.equal(frames.seen.length, 0)
})

test('a toast opened after the host warmed a taller menu presents its own frame', async () => {
  const { native, frames, order, popup } = with_frames(fake_native())
  await popup.prefetch('<html>menu</html>', 340, 1598)
  const handle = await popup.open({ document: '<html>toast</html>', x: 3400, y: 0, width: 320, height: 79 })
  native.inbox.push('{"type":"frame","seq":2,"window":42,"width":340,"height":1598,"stride":1360,"depth":32}')
  native.inbox.push('{"type":"frame","seq":3,"window":42,"width":320,"height":79,"stride":1280,"depth":32}')
  await handle.poll()
  await handle.poll()
  assert.deepEqual(frames.seen.map((frame) => [frame.width, frame.height]), [[320, 79]])
  assert.deepEqual(order, ['present', 'show'])
})

test('a poll fails quietly but loudly when the frame cannot be presented', async () => {
  const { native, frames, popup } = with_frames(fake_native())
  frames.deliver = async () => new Error('dri3/present unavailable')
  const handle = await popup.open({ document: 'a', x: 0, y: 24, width: 300, height: 100 })
  await handle.move({ x: 0, y: 24, width: 4, height: 3 })
  native.inbox.push('{"type":"frame","seq":3,"window":42,"width":4,"height":3,"stride":16,"depth":32}')
  assert.deepEqual(await handle.poll(), {
    type: 'frame',
    seq: 3,
    window: 42,
    width: 4,
    height: 3,
    stride: 16,
    depth: 32,
  })
  assert.equal(await handle.alive(), true)
})

test('two overlapping opens keep only the newest popup', async () => {
  const native = fake_native()
  const popup = create_popup({ native })
  const first = popup.open({ document: 'old', x: 0, y: 24, width: 300, height: 100 })
  const second = popup.open({ document: 'new', x: 0, y: 24, width: 300, height: 100 })
  assert.equal(await first, null)
  const handle = await second
  assert.ok(handle !== null)
  assert.deepEqual(kinds(native), ['open'])
  assert.equal(open_call(native)[1], 'new')
})

test('closing after a newer open does not tear down the shared frame pipe', async () => {
  const native = fake_native()
  let closed = 0
  const frames = {
    warm: async () => null,
    reset: () => {},
    deliver: async () => null,
    async close() {
      closed += 1
      return null
    },
  }
  const popup = create_popup({ native, frames })
  const first = await popup.open({ document: 'one', x: 0, y: 24, width: 300, height: 100 })
  const first_close = first.close()
  const second = await popup.open({ document: 'two', x: 0, y: 24, width: 300, height: 100 })
  assert.ok(second !== null)
  await first_close
  assert.equal(closed, 0)
  await second.close()
  assert.equal(closed, 1)
})

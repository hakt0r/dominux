// tray-popup — the JS half of the WebKit popup: message parsing, the native
// adapter's sequencing and the registry⇄popup host. A fake native stands in for
// libdominux.so, so this file never loads the shim or touches X11.

import { assert, test } from 'test:runner'
import { create_popup, parse_message } from '../src/tray/popup.js'
import { menu_height } from '../src/tray/host.js'
import { item, menu, section } from '../src/tray/provider.js'
import { HEADER_HEIGHT } from '../src/tray/kit.js'
import { fake_native, host_fixture, kinds, last_call, open_call, open_popup } from './tray-popup-helpers.js'

test('prefetch forwards the document and size without opening a popup', async () => {
  const native = fake_native()
  const popup = create_popup({ native })
  assert.equal(await popup.prefetch('<html>p</html>', 300, 180), true)
  assert.deepEqual(kinds(native), ['prefetch'])
  assert.deepEqual(last_call(native), ['prefetch', '<html>p</html>', 300, 180])
})

test('prefetch reports native failures as false', async () => {
  const refusing = { ...fake_native(), prefetch: async () => -1 }
  assert.equal(await create_popup({ native: refusing }).prefetch('x', 10, 20), false)

  const throwing = {
    ...fake_native(),
    prefetch: async () => {
      throw new Error('renderer gone')
    },
  }
  assert.equal(await create_popup({ native: throwing }).prefetch('x', 10, 20), false)
})

test('parse_message accepts a JSON object and rejects everything else', () => {
  assert.deepEqual(parse_message('{"type":"action","action":"up"}'), { type: 'action', action: 'up' })
  assert.deepEqual(parse_message('{"type":"size","width":300,"height":180}'), { type: 'size', width: 300, height: 180 })
  assert.equal(parse_message('not json'), null)
  assert.equal(parse_message(''), null)
  assert.equal(parse_message('null'), null)
  assert.equal(parse_message('42'), null)
  assert.equal(parse_message('[1,2]'), null)
  assert.equal(parse_message(undefined), null)
})

test('menu_height stacks the kit header and rows without a footer', () => {
  const model = menu({
    title: 'M',
    footer: 'nmcli',
    sections: [section('S', [item({ label: 'a' }), item({ label: 'b' })])],
  })
  assert.equal(menu_height(model), HEADER_HEIGHT + 3 * 36 + 8 + 22)
  assert.equal(menu_height(menu({ title: 'M', sections: [] })), HEADER_HEIGHT + 22)
})

test('popup opens once and sequences update, move, poll and close', async () => {
  const native = fake_native()
  const popup = create_popup({ native })
  const handle = await popup.open({ document: '<html>a</html>', x: 10, y: 24, width: 320, height: 200 })
  assert.ok(handle !== null)
  assert.deepEqual(native.calls[0], ['open', '<html>a</html>', 10, 24, 320, 200])

  native.inbox.push('{"type":"dismiss"}')
  assert.deepEqual(await handle.poll(), { type: 'dismiss' })
  assert.equal(await handle.poll(), null)

  assert.equal(await handle.update('<html>b</html>'), true)
  assert.deepEqual(last_call(native), ['update', '<html>b</html>'])
  assert.equal(await handle.move({ x: 4, y: 5, width: 300, height: 120 }), true)
  assert.deepEqual(last_call(native), ['move', 4, 5, 300, 120])

  assert.equal(await handle.close(), true)
  assert.equal(await handle.close(), true)
  assert.equal(kinds(native).filter((kind) => kind === 'close').length, 1)
  assert.equal(await handle.poll(), null)
})

test('closing a popup handle closes its frame pipe', async () => {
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
  const handle = await popup.open({ document: 'x', x: 0, y: 0, width: 10, height: 10 })
  assert.equal(await handle.close(), true)
  assert.equal(closed, 1, 'the frame pipe and its owned connection close with the popup')
})

test('only one popup exists at a time', async () => {
  const native = fake_native()
  const popup = create_popup({ native })
  const first = await popup.open({ document: 'one', x: 0, y: 24, width: 300, height: 100 })
  const second = await popup.open({ document: 'two', x: 0, y: 24, width: 300, height: 100 })
  assert.ok(second !== null)
  assert.deepEqual(kinds(native), ['open', 'close', 'open'])
  assert.equal(await first.poll(), null)
})

test('popup reports native failures as values', async () => {
  const refusing = { ...fake_native(), open: async () => -1 }
  assert.equal(
    await create_popup({ native: refusing }).open({ document: 'x', x: 0, y: 0, width: 10, height: 10 }),
    null,
  )

  const throwing = {
    ...fake_native(),
    poll: async () => {
      throw new Error('ring gone')
    },
  }
  const handle = await open_popup(throwing)
  assert.equal(await handle.poll(), null)
  assert.equal(await handle.update('later'), true)
})

test('host renders the provider menu at the clicked coordinates', async () => {
  const { native, host } = host_fixture()
  assert.equal(await host.open('net', 40, 24), 'net')
  const opened = open_call(native)
  assert.equal(opened[0], 'open')
  assert.ok(opened[1].includes('<title>Network</title>'))
  assert.equal(opened[2], 26)
  assert.equal(opened[3], 24)
  assert.equal(opened[4], 328)
  assert.ok(opened[5] >= HEADER_HEIGHT)
  assert.equal(host.open_id, 'net')
})

test('a fresh open prefetches the same document before the window is mapped', async () => {
  const { native, host } = host_fixture()
  await host.open('net', 40, 24)
  const opened = open_call(native)
  const before = native.calls
    .slice(0, native.calls.indexOf(opened))
    .reverse()
    .find((call) => call[0] === 'prefetch')
  assert.ok(before !== undefined)
  assert.equal(before[1], opened[1])
  assert.equal(before[2], opened[4])
})

test('a resident re-render does not prefetch while the window is open', async () => {
  const { native, host } = host_fixture()
  await host.open('net', 40, 24)
  const before = kinds(native).filter((kind) => kind === 'prefetch').length
  await host.open('bt', 60, 24)
  assert.equal(kinds(native).filter((kind) => kind === 'prefetch').length, before)
})

test('closing prefetches the shown document for the next open', async () => {
  const { native, host } = host_fixture()
  await host.open('net', 40, 24)
  native.calls.length = 0
  await host.close()
  const prefetched = native.calls.find((call) => call[0] === 'prefetch')
  assert.ok(prefetched !== undefined)
  assert.ok(prefetched[1].includes('<title>Network</title>'))
})

test('host clamps x to the screen width it is told', async () => {
  const { native, host } = host_fixture({ anchor: { height: 24, width: 500 } })
  await host.open('net', 400, 24)
  assert.equal(open_call(native)[2], 168)
})

test('host drops below the anchor when y is above it', async () => {
  const { native, host } = host_fixture({ anchor: { height: 28 } })
  await host.open('net', 0, 0)
  assert.equal(open_call(native)[3], 28)
})

test('reopening the same provider updates in place without a second window', async () => {
  const { native, host } = host_fixture()
  await host.open('net', 40, 24)
  await host.open('net', 60, 24)
  assert.deepEqual(kinds(native).filter((kind) => kind !== 'prefetch'), ['open', 'move', 'update'])
  // The target geometry precedes the document so the new layout renders at the
  // size it will be presented at; the visible window commits with the frame.
  assert.ok(kinds(native).indexOf('move') < kinds(native).indexOf('update'))
})

const flush = async (rounds = 24) => {
  for (let step = 0; step < rounds; step += 1) await Promise.resolve()
}

test('an action reaches the open provider and re-renders even when it returns false', async () => {
  const { native, seen, host } = host_fixture()
  await host.open('bt', 20, 24)
  native.inbox.push('{"type":"action","action":"scan"}')
  await host.poll()
  assert.deepEqual(seen, ['bt:scan'])

  await host.open('net', 20, 24)
  native.inbox.push('{"type":"action","action":"toggle"}')
  await host.poll()
  await flush()
  assert.deepEqual(seen, ['bt:scan', 'net:toggle'])
  const rendered = native.calls.filter((call) => call[0] === 'update').pop()
  assert.ok(rendered[1].includes('data-on="true"'))
  assert.ok(rendered[1].includes('Wi-Fi on'))
  assert.equal(host.open_id, 'net')
})

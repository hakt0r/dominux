// tray-popup — the JS half of the WebKit popup: message parsing, the native
// adapter's sequencing and the registry⇄popup host. A fake native stands in for
// libdominux.so, so this file never loads the shim or touches X11.

import { test, assert } from 'test:runner'
import { create_popup, parse_message } from '../src/tray/popup.js'
import { create_host, menu_height } from '../src/tray/host.js'
import { create_provider, item, menu, section } from '../src/tray/provider.js'
import { create_registry } from '../src/tray/registry.js'
import { HEADER_HEIGHT } from '../src/tray/kit.js'

const fake_native = () => {
  const calls = []
  const inbox = []
  return {
    calls,
    inbox,
    async open(document, x, y, width, height) {
      calls.push(['open', document, x, y, width, height])
      return 0
    },
    async update(document) {
      calls.push(['update', document])
      return 0
    },
    async prefetch(document, width, height) {
      calls.push(['prefetch', document, width, height])
      return 0
    },
    async move(x, y, width, height) {
      calls.push(['move', x, y, width, height])
      return 0
    },
    async close() {
      calls.push(['close'])
      return 0
    },
    async poll() {
      calls.push(['poll'])
      return inbox.shift() ?? null
    },
    async alive() {
      return 1
    },
  }
}

const kinds = (native) => native.calls.map((call) => call[0])
const last_call = (native) => native.calls[native.calls.length - 1]
const open_call = (native) => native.calls.find((call) => call[0] === 'open')

const open_popup = (native) =>
  create_popup({ native }).open({ document: '<html>a</html>', x: 10, y: 24, width: 320, height: 200 })

const net_provider = (seen) => {
  let on = false
  return create_provider({
    id: 'net',
    title: 'Network',
    element: () => ({ text: on ? 'net on' : 'net off', tone: 'good' }),
    menu: () =>
      menu({
        title: 'Network',
        width: 300,
        sections: [
          section('Wi-Fi', [
            item({ kind: 'toggle', action: 'toggle', label: on ? 'Wi-Fi on' : 'Wi-Fi off', checked: on }),
          ]),
        ],
      }),
    act: async (action) => {
      seen.push(`net:${action}`)
      if (action === 'toggle') on = !on
      return false
    },
  })
}

const bt_provider = (seen) =>
  create_provider({
    id: 'bt',
    title: 'Bluetooth',
    element: () => ({ text: 'bt', tone: 'text' }),
    menu: () => menu({ title: 'Bluetooth', width: 280, sections: [section('', [item({ action: 'scan', label: 'Scan' })])] }),
    act: async (action) => seen.push(`bt:${action}`),
  })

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

test('menu_height stacks the kit header, rows and footer', () => {
  const model = menu({
    title: 'M',
    footer: 'nmcli',
    sections: [section('S', [item({ label: 'a' }), item({ label: 'b' })])],
  })
  assert.equal(menu_height(model), HEADER_HEIGHT + 34 + 2 * 34 + 8 + 26)
  assert.equal(menu_height(menu({ title: 'M', sections: [] })), HEADER_HEIGHT)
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
  assert.equal(await create_popup({ native: refusing }).open({ document: 'x', x: 0, y: 0, width: 10, height: 10 }), null)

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

const host_fixture = (options = {}) => {
  const native = fake_native()
  const seen = []
  const registry = create_registry([net_provider(seen), bt_provider(seen)])
  const host = create_host({ registry, popup: create_popup({ native }), ...options })
  return { native, seen, registry, host }
}

test('host renders the provider menu at the clicked coordinates', async () => {
  const { native, host } = host_fixture()
  assert.equal(await host.open('net', 40, 24), 'net')
  const opened = open_call(native)
  assert.equal(opened[0], 'open')
  assert.ok(opened[1].includes('<title>Network</title>'))
  assert.equal(opened[2], 40)
  assert.equal(opened[3], 24)
  assert.equal(opened[4], 340)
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
  assert.equal(open_call(native)[2], 160)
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
  assert.deepEqual(kinds(native).filter((kind) => kind !== 'prefetch'), ['open', 'update'])
  // The window only changes shape once the new frame is presented: a move here
  // would show the previous document stretched into the new geometry.
  assert.equal(native.calls.some((call) => call[0] === 'move'), false)
})

test('an action reaches the open provider and re-renders even when it returns false', async () => {
  const { native, seen, host } = host_fixture()
  await host.open('bt', 20, 24)
  native.inbox.push('{"type":"action","action":"scan"}')
  await host.poll()
  assert.deepEqual(seen, ['bt:scan'])

  await host.open('net', 20, 24)
  native.inbox.push('{"type":"action","action":"toggle"}')
  await host.poll()
  assert.deepEqual(seen, ['bt:scan', 'net:toggle'])
  const rendered = native.calls.filter((call) => call[0] === 'update').pop()
  assert.ok(rendered[1].includes('data-on="true"'))
  assert.ok(rendered[1].includes('Wi-Fi on'))
  assert.equal(host.open_id, 'net')
})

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
  assert.deepEqual(last_call(native), ['move', 40, 24, opened[4], opened[5]])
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

const fake_frames = () => {
  const seen = []
  return {
    seen,
    resets: 0,
    async warm() {},
    async deliver(message) {
      seen.push(message)
      return null
    },
    reset() {
      this.resets += 1
    },
  }
}

const with_frames = (native) => {
  native.frame = async () => 48
  const frames = fake_frames()
  const order = []
  const deliver = frames.deliver
  frames.deliver = async (...args) => {
    order.push('present')
    await deliver(...args)
    return true
  }
  native.show = async () => {
    order.push('show')
    return 0
  }
  return { native, frames, order, popup: create_popup({ native, frames }) }
}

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
  assert.deepEqual(await handle.poll(), { type: 'frame', seq: 3, window: 42, width: 4, height: 3, stride: 16, depth: 32 })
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

// notify-icons — app_icon / desktop-entry / image-data / image-path resolution
// to RGBA and data URIs, toast and centre rendering, and truthful capabilities.

import { assert, test } from 'test:runner'
import {
  create_notification_icons,
  create_notifications,
  decode_image_data,
  has_icon_source,
  NOTIFICATIONS_INTERFACE,
  NOTIFICATIONS_PATH,
  parse_desktop_icon,
} from '../src/notify/index.js'

const settle = async (rounds = 24) => {
  for (let index = 0; index < rounds; index += 1) await Promise.resolve()
}

const xpm = (r, g, b) =>
  `/* XPM */
static char * icon_xpm[] = {
"1 1 1 1",
"a c #${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}",
"a"
};`

const icon_of = (r, g, b, a = 255) => ({ width: 1, height: 1, rgba: Uint8Array.from([r, g, b, a]) })

test('decode_image_data honours rowstride, channels and alpha', () => {
  const pixels = new Uint8Array(14)
  pixels.set([10, 20, 30, 40, 50, 60, 0, 0], 0)
  pixels.set([70, 80, 90, 100, 110, 120], 8)
  const rgb = decode_image_data([2, 2, 8, false, 8, 3, pixels])
  assert.equal(rgb.width, 2)
  assert.equal(rgb.height, 2)
  assert.deepEqual([...rgb.rgba], [
    10,
    20,
    30,
    255,
    40,
    50,
    60,
    255,
    70,
    80,
    90,
    255,
    100,
    110,
    120,
    255,
  ])
  const rgba = decode_image_data([1, 1, 4, true, 8, 4, Uint8Array.from([1, 2, 3, 4])])
  assert.deepEqual([...rgba.rgba], [1, 2, 3, 4])
  const opaque = decode_image_data([1, 1, 4, false, 8, 4, Uint8Array.from([1, 2, 3, 4])])
  assert.deepEqual([...opaque.rgba], [1, 2, 3, 255])
  assert.equal(decode_image_data([1, 1, 4, true, 16, 4, new Uint8Array(4)]), null)
  assert.equal(decode_image_data([1, 1, 4, true, 8, 5, new Uint8Array(5)]), null)
  assert.equal(decode_image_data([1, 2, 4, true, 8, 4, new Uint8Array(4)]), null)
  assert.equal(decode_image_data([0, 1, 0, true, 8, 4, new Uint8Array(4)]), null)
  assert.equal(decode_image_data(null), null)
})

test('has_icon_source detects app_icon, image hints and desktop-entry', () => {
  assert.equal(has_icon_source({ app_icon: 'mail' }), true)
  assert.equal(
    has_icon_source({ app_icon: '', hints: new Map([['image-data', [1, 1, 4, true, 8, 4, new Uint8Array(4)]]]) }),
    true,
  )
  assert.equal(has_icon_source({ app_icon: '', hints: new Map([['image_path', '/x.png']]) }), true)
  assert.equal(has_icon_source({ app_icon: '', hints: new Map([['desktop-entry', 'mail']]) }), true)
  assert.equal(has_icon_source({ app_icon: '', hints: new Map([['urgency', 2]]) }), false)
  assert.equal(has_icon_source({}), false)
})

test('image-data wins, invalid image-data is ignored and app_icon is used', async () => {
  const calls = []
  const icons = create_notification_icons({
    resolver: async (name) => {
      calls.push(name)
      return icon_of(1, 2, 3)
    },
  })
  const data = [1, 1, 4, true, 8, 4, Uint8Array.from([200, 100, 50, 255])]
  const from_data = await icons.resolve({
    app_icon: 'fallback',
    hints: new Map([['image-data', data]]),
  })
  assert.deepEqual(calls, [])
  assert.equal(from_data.source, 'image-data')
  assert.equal(from_data.width, 1)
  assert.deepEqual([...from_data.rgba], [200, 100, 50, 255])
  assert.ok(from_data.data_uri.startsWith('data:image/png;base64,'))

  const from_alias = await icons.resolve({
    app_icon: '',
    hints: new Map([['image_data', data]]),
  })
  assert.equal(from_alias.source, 'image-data')

  const fallback = await icons.resolve({
    app_icon: 'fallback',
    hints: new Map([['image-data', [1, 1, 4, true, 8, 5, new Uint8Array(5)]]]),
  })
  assert.deepEqual(calls, ['fallback'])
  assert.equal(fallback.source, 'app-icon')
  assert.equal(fallback.width, 1)
})

test('absolute image-path and SVG app_icon load through the injected filesystem', async () => {
  const files = new Map([
    ['/icons/app.xpm', new TextEncoder().encode(xpm(7, 8, 9))],
    ['/icons/app.svg', new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>')],
  ])
  const icons = create_notification_icons({
    read_file: async (path) => {
      const data = files.get(path)
      if (data === undefined) throw new Error(`ENOENT ${path}`)
      return data
    },
  })
  const xpm_icon = await icons.resolve({
    app_icon: 'ignored',
    hints: new Map([['image-path', '/icons/app.xpm']]),
  })
  assert.equal(xpm_icon.source, 'image-path')
  assert.equal(xpm_icon.path, '/icons/app.xpm')
  assert.deepEqual([...xpm_icon.rgba], [7, 8, 9, 255])
  assert.equal(
    xpm_icon.data_uri,
    (await icons.resolve({ hints: new Map([['image_path', '/icons/app.xpm']]) })).data_uri,
  )
  const svg_icon = await icons.resolve({ app_icon: '/icons/app.svg' })
  assert.equal(svg_icon.format, 'svg')
  assert.equal(svg_icon.source, 'app-icon')
  assert.ok(svg_icon.data_uri.startsWith('data:image/svg+xml;base64,'))
  assert.equal(await icons.resolve({ app_icon: '/icons/missing.png' }), null)
})

test('desktop-entry resolves its Icon= through the applications dirs', async () => {
  const files = new Map([
    ['/usr/share/applications/mail.desktop', new TextEncoder().encode('[Desktop Entry]\nName=Mail\nIcon=mail-icon\n')],
  ])
  assert.equal(parse_desktop_icon('[Desktop Entry]\nIcon=mail-icon\nName=Mail'), 'mail-icon')
  assert.equal(parse_desktop_icon('[Desktop Action x]\nIcon=wrong\n'), '')
  const calls = []
  const icons = create_notification_icons({
    read_file: async (path) => {
      const data = files.get(path)
      if (data === undefined) throw new Error(`ENOENT ${path}`)
      return data
    },
    env: (name) => (name === 'HOME' ? '/home/u' : name === 'XDG_DATA_DIRS' ? '/usr/share' : null),
    resolver: async (name) => {
      calls.push(name)
      return name === 'mail-icon' ? icon_of(5, 6, 7) : null
    },
  })
  const icon = await icons.resolve({ app_icon: '', hints: new Map([['desktop-entry', 'mail']]) })
  assert.deepEqual(calls, ['mail-icon'])
  assert.equal(icon.source, 'desktop-entry')
  assert.deepEqual([...icon.rgba], [5, 6, 7, 255])
})

const fake_bus = () => {
  const calls = { request_name: [], on: [], emit: [], send: [] }
  const handlers = []
  let serial = 100
  const bus = {
    calls,
    async request_name(name) {
      calls.request_name.push(name)
      return { code: 1 }
    },
    async release_name() {
      return { code: 1 }
    },
    on(rule, handler) {
      calls.on.push(rule)
      handlers.push(handler)
      return () => {}
    },
    emit(message) {
      calls.emit.push(message)
      return 1
    },
    send(fields) {
      calls.send.push(fields)
      return 1
    },
    deliver(message) {
      for (const handler of [...handlers]) handler(message)
    },
    notify({ app_name = 'App', app_icon = '', summary = 'Hello', hints = new Map(), actions = [] } = {}) {
      serial += 1
      bus.deliver({
        type: 'method_call',
        sender: ':1.7',
        path: NOTIFICATIONS_PATH,
        interface: NOTIFICATIONS_INTERFACE,
        member: 'Notify',
        signature: 'ussssasa{sv}i',
        body: [app_name, 0, app_icon, summary, 'body', actions, hints, -1],
        serial,
      })
      return serial
    },
    call(member, body = []) {
      serial += 1
      bus.deliver({
        type: 'method_call',
        sender: ':1.7',
        path: NOTIFICATIONS_PATH,
        interface: NOTIFICATIONS_INTERFACE,
        member,
        body,
        serial,
      })
      return serial
    },
    reply(serial) {
      return calls.send.find((fields) => fields.replySerial === serial) ?? null
    },
  }
  return bus
}

const fake_popup = () => {
  const opens = []
  let current = null
  return {
    opens,
    get current() {
      return current
    },
    async prefetch() {
      return true
    },
    async open(box) {
      const record = { document: box.document, inbox: [], closed: false }
      record.handle = {
        async update(document) {
          record.document = document
          return true
        },
        async move() {
          return true
        },
        async poll() {
          return record.inbox.shift() ?? null
        },
        async close() {
          record.closed = true
          return true
        },
      }
      opens.push(record)
      current = record
      return record.handle
    },
  }
}

test('Notify resolves an icon onto the record and renders it in toast and centre', async () => {
  const bus = fake_bus()
  const popup = fake_popup()
  const resolver = {
    async resolve(name) {
      return name === 'mail-icon' ? icon_of(10, 20, 30) : null
    },
  }
  const service = create_notifications({
    bus,
    open_popup: () => popup,
    icons: resolver,
    now: () => 1000,
    display: { width: 1000, height: 800 },
  })
  await service.start()
  const serial = bus.notify({ app_name: 'Mail', app_icon: 'mail-icon', summary: 'New mail' })
  await settle()
  assert.equal(bus.reply(serial).signature, 'u')
  assert.equal(bus.reply(serial).body[0], 1)
  const record = service.provider().menu().sections[0].items[0]
  assert.ok(record.image.startsWith('data:image/png;base64,'), 'the centre card carries the icon')
  await service.pump(1000)
  assert.ok(popup.current.document.includes('<img class="app-ico"'))
  assert.ok(popup.current.document.includes('data:image/png;base64,'))
  await service.show_centre()
  assert.ok(popup.current.document.includes('class="ico img"'))
  assert.ok(popup.current.document.includes('data:image/png;base64,'))
  await service.stop()
})

test('image-data hints render without a resolver and invalid hints fall back', async () => {
  const bus = fake_bus()
  const popup = fake_popup()
  const service = create_notifications({ bus, open_popup: () => popup, now: () => 1000 })
  await service.start()
  const pixels = Uint8Array.from([10, 20, 30, 255])
  const serial = bus.notify({
    summary: 'Shot',
    hints: new Map([['image-data', [1, 1, 4, true, 8, 4, pixels]]]),
  })
  await settle()
  assert.equal(bus.reply(serial).body[0], 1)
  const card = service.provider().menu().sections[0].items[0]
  assert.ok(card.image.startsWith('data:image/png;base64,'))
  const bad = bus.notify({
    summary: 'Bad hint',
    hints: new Map([['image_data', [1, 1, 4, true, 8, 5, pixels]]]),
  })
  await settle()
  assert.equal(bus.reply(bad).signature, 'u')
  assert.equal(service.provider().menu().sections[0].items[0].image, undefined)
  await service.stop()
})

test('desktop-entry accepts an absolute path and image-path loads file:// names', async () => {
  const files = new Map([
    [
      '/usr/share/applications/chat.desktop',
      new TextEncoder().encode('[Desktop Entry]\nName=Chat\nIcon=/icons/chat.xpm\n'),
    ],
    ['/icons/chat.xpm', new TextEncoder().encode(xpm(11, 22, 33))],
  ])
  const icons = create_notification_icons({
    read_file: async (path) => {
      const data = files.get(path)
      if (data === undefined) throw new Error(`ENOENT ${path}`)
      return data
    },
    env: (name) => (name === 'HOME' ? '/home/u' : name === 'XDG_DATA_DIRS' ? '/usr/share' : null),
  })
  const desktop = await icons.resolve({
    app_icon: '',
    hints: new Map([['desktop-entry', '/usr/share/applications/chat.desktop']]),
  })
  assert.equal(desktop.source, 'desktop-entry')
  assert.deepEqual([...desktop.rgba], [11, 22, 33, 255])
  const path_hint = await icons.resolve({ hints: new Map([['image-path', 'file:///icons/chat.xpm']]) })
  assert.equal(path_hint.source, 'image-path')
  assert.deepEqual([...path_hint.rgba], [11, 22, 33, 255])
})

test('the toast falls back to an app monogram when there is no icon', async () => {
  const bus = fake_bus()
  const popup = fake_popup()
  const service = create_notifications({ bus, open_popup: () => popup, now: () => 1000 })
  await service.start()
  bus.notify({ app_name: 'Mail', summary: 'Hello' })
  await settle()
  await service.pump(1000)
  assert.ok(popup.current.document.includes('<span class="app-ico mono" aria-hidden="true">M</span>'))
  await service.stop()
})

test('GetCapabilities omits icon-static when icons or the popup are unavailable', async () => {
  const cases = [
    [{}, true],
    [{ icon_static: false }, false],
    [{ icon_static: true }, true],
    [{ open_popup: null }, false],
    [{ icons: false }, false],
    [{ icon_decoder: false }, false],
    [{ icon_decoder: true, icons: false }, false],
    [{ resolve_icon: null }, false],
  ]
  for (const [options, expected] of cases) {
    const bus = fake_bus()
    const service = create_notifications({ bus, now: () => 1000, ...options })
    await service.start()
    const serial = bus.call('GetCapabilities')
    await settle(8)
    const reply = bus.reply(serial)
    assert.equal(reply.signature, 'as')
    const caps = reply.body[0]
    assert.equal(caps.includes('icon-static'), expected, JSON.stringify(options))
    assert.ok(caps.includes('body'))
    assert.ok(caps.includes('actions'))
    await service.stop()
  }
})

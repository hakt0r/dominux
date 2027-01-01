import { assert, test } from 'test:runner'
import {
  APPEARANCE_NAMESPACE,
  DESKTOP_INTERFACE_NAMESPACE,
} from '../src/subsystems/portal/settings.js'
import { PORTAL_NAME, PORTAL_PATH, REQUEST_INTERFACE, SESSION_INTERFACE } from '../src/subsystems/portal/service.js'
import {
  SECRET_BACKEND_INTERFACE,
  SECRET_BACKEND_PATH,
  SECRET_SERVICE,
} from '../src/subsystems/portal/secret.js'
import { start_portal } from '../src/subsystems/portal/index.js'
import {
  call,
  deliver,
  errors_of,
  fake_bus,
  fixture,
  flush,
  last_reply,
  responses,
  signals_of,
} from './portal-helpers.js'

await test('portal requests the Desktop name, subscribes to its subtree and releases on stop', async () => {
  const { bus, portal } = fixture()
  assert.deepEqual(await portal.start(), { code: 1 })
  assert.equal(portal.owned, true)
  assert.deepEqual(bus.calls.request_name, [[PORTAL_NAME, 0]])
  assert.deepEqual(bus.calls.on, [{ type: 'method_call', path_namespace: PORTAL_PATH }])
  await portal.stop()
  assert.equal(portal.owned, false)
  assert.deepEqual(bus.calls.release_name, [PORTAL_NAME])
})

await test('Settings.Read returns the legacy nested variant while ReadOne unwraps it', async () => {
  const { bus, portal } = fixture()
  await portal.start()
  await deliver(bus, call('org.freedesktop.portal.Settings', 'Read', 'ss', [APPEARANCE_NAMESPACE, 'color-scheme']))
  assert.equal(last_reply(bus).signature, 'v')
  assert.deepEqual(last_reply(bus).body, [
    { signature: 'v', value: { signature: 'u', value: 1 } },
  ])
  await deliver(bus, call('org.freedesktop.portal.Settings', 'ReadOne', 'ss', [APPEARANCE_NAMESPACE, 'contrast']))
  assert.deepEqual(last_reply(bus).body, [{ signature: 'u', value: 0 }])
  await deliver(bus, call('org.freedesktop.portal.Settings', 'ReadAll', 'as', [[APPEARANCE_NAMESPACE]]))
  const all = last_reply(bus)
  assert.equal(all.signature, 'a{sa{sv}}')
  const table = all.body[0].get(APPEARANCE_NAMESPACE)
  assert.deepEqual(table.get('color-scheme'), { signature: 'u', value: 1 })
  assert.deepEqual(table.get('contrast'), { signature: 'u', value: 0 })
})

await test('Settings exposes org.gnome.desktop.interface defaults for GTK icon and theme lookups', async () => {
  const { bus, portal } = fixture()
  await portal.start()
  await deliver(bus, call('org.freedesktop.portal.Settings', 'Read', 'ss', [
    DESKTOP_INTERFACE_NAMESPACE,
    'icon-theme',
  ]))
  assert.deepEqual(last_reply(bus).body, [
    { signature: 'v', value: { signature: 's', value: 'Adwaita' } },
  ])
  await deliver(bus, call('org.freedesktop.portal.Settings', 'ReadOne', 'ss', [
    DESKTOP_INTERFACE_NAMESPACE,
    'enable-animations',
  ]))
  assert.deepEqual(last_reply(bus).body, [{ signature: 'b', value: true }])
  await deliver(bus, call('org.freedesktop.portal.Settings', 'ReadOne', 'ss', [
    DESKTOP_INTERFACE_NAMESPACE,
    'cursor-size',
  ]))
  assert.deepEqual(last_reply(bus).body, [{ signature: 'i', value: 24 }])
  await deliver(bus, call('org.freedesktop.portal.Settings', 'ReadAll', 'as', [[DESKTOP_INTERFACE_NAMESPACE]]))
  const all = last_reply(bus)
  assert.equal(all.signature, 'a{sa{sv}}')
  const table = all.body[0].get(DESKTOP_INTERFACE_NAMESPACE)
  for (const key of [
    'icon-theme',
    'gtk-theme',
    'font-name',
    'monospace-font-name',
    'cursor-theme',
    'cursor-size',
    'enable-animations',
  ]) {
    assert.ok(table.has(key), `${key} is exposed`)
  }
  assert.deepEqual(table.get('gtk-theme'), { signature: 's', value: 'Adwaita' })
})

await test('Settings icon-theme honours DOMINUX_ICON_THEME from the portal environment', async () => {
  const { bus, portal } = fixture({ portal_env: { DOMINUX_ICON_THEME: 'Papirus' } })
  await portal.start()
  await deliver(bus, call('org.freedesktop.portal.Settings', 'ReadOne', 'ss', [
    DESKTOP_INTERFACE_NAMESPACE,
    'icon-theme',
  ]))
  assert.deepEqual(last_reply(bus).body, [{ signature: 's', value: 'Papirus' }])
})

await test('Settings.Read of an unknown key is the portal NotFound error', async () => {
  const { bus, portal } = fixture()
  await portal.start()
  await deliver(bus, call('org.freedesktop.portal.Settings', 'Read', 'ss', [APPEARANCE_NAMESPACE, 'accent-color']))
  assert.equal(errors_of(bus).at(-1).errorName, 'org.freedesktop.portal.Error.NotFound')
})

await test('Properties expose the version of each portal interface and power-saver state', async () => {
  const { bus, portal } = fixture()
  await portal.start()
  await deliver(bus, call('org.freedesktop.DBus.Properties', 'Get', 'ss', [
    'org.freedesktop.portal.Settings',
    'version',
  ]))
  assert.deepEqual(last_reply(bus).body, [{ signature: 'u', value: 2 }])
  await deliver(bus, call('org.freedesktop.DBus.Properties', 'Get', 'ss', [
    'org.freedesktop.portal.PowerProfileMonitor',
    'power-saver-enabled',
  ]))
  assert.deepEqual(last_reply(bus).body, [{ signature: 'b', value: false }])
  await deliver(bus, call('org.freedesktop.DBus.Properties', 'GetAll', 's', [
    'org.freedesktop.portal.PowerProfileMonitor',
  ]))
  const all = last_reply(bus).body[0]
  assert.deepEqual(all.get('version'), { signature: 'u', value: 1 })
  assert.deepEqual(all.get('power-saver-enabled'), { signature: 'b', value: false })
  await deliver(bus, call('org.freedesktop.DBus.Properties', 'Set', 'ssv', [
    'org.freedesktop.portal.Settings',
    'version',
    { signature: 'u', value: 3 },
  ]))
  assert.equal(errors_of(bus).at(-1).errorName, 'org.freedesktop.DBus.Error.PropertyReadOnly')
})

await test('NetworkMonitor reports the connected desktop state', async () => {
  const { bus, portal } = fixture()
  await portal.start()
  await deliver(bus, call('org.freedesktop.portal.NetworkMonitor', 'GetStatus'))
  const status = last_reply(bus).body[0]
  assert.equal(last_reply(bus).signature, 'a{sv}')
  assert.deepEqual(status.get('available'), { signature: 'b', value: true })
  assert.deepEqual(status.get('metered'), { signature: 'b', value: false })
  assert.deepEqual(status.get('connectivity'), { signature: 'u', value: 4 })
  await deliver(bus, call('org.freedesktop.portal.NetworkMonitor', 'GetAvailable'))
  assert.deepEqual(last_reply(bus).body, [true])
  await deliver(bus, call('org.freedesktop.portal.NetworkMonitor', 'CanReach', 'su', ['example.com', 443]))
  assert.deepEqual(last_reply(bus).body, [true])
})

await test('Inhibit.CreateMonitor returns a request handle then responds with a session handle', async () => {
  const { bus, portal } = fixture()
  await portal.start()
  const options = new Map([
    ['handle_token', { signature: 's', value: 'TOKEN' }],
    ['session_handle_token', { signature: 's', value: 'SESS' }],
  ])
  await deliver(bus, call(
    'org.freedesktop.portal.Inhibit',
    'CreateMonitor',
    'sa{sv}',
    ['', options],
    { sender: ':1.63' },
  ))
  assert.equal(last_reply(bus).signature, 'o')
  assert.deepEqual(last_reply(bus).body, ['/org/freedesktop/portal/desktop/request/1_63/TOKEN'])
  const request = responses(bus).at(-1)
  assert.equal(request.path, '/org/freedesktop/portal/desktop/request/1_63/TOKEN')
  assert.equal(request.destination, ':1.63')
  assert.equal(request.interface, REQUEST_INTERFACE)
  assert.equal(request.signature, 'ua{sv}')
  assert.equal(request.body[0], 0)
  assert.deepEqual(request.body[1].get('session_handle'), {
    signature: 's',
    value: '/org/freedesktop/portal/desktop/session/1_63/SESS',
  })
  const session_path = '/org/freedesktop/portal/desktop/session/1_63/SESS'
  await deliver(bus, call(SESSION_INTERFACE, 'Close', '', [], { sender: ':1.63', path: session_path }))
  assert.equal(last_reply(bus).signature, '')
  const closed = signals_of(bus, 'Closed').at(-1)
  assert.equal(closed.path, session_path)
  assert.equal(closed.interface, SESSION_INTERFACE)
  assert.deepEqual(closed.body, [session_path])
})

await test('Request.Close cancels a pending request and drops the late response', async () => {
  const pending = Promise.withResolvers()
  const { bus, portal } = fixture({ reply: () => pending.promise })
  await portal.start()
  await deliver(bus, call(
    'org.freedesktop.portal.Secret',
    'RetrieveSecret',
    'ha{sv}',
    [0, new Map([['handle_token', { signature: 's', value: 'PEND' }]])],
    { sender: ':1.46', fds: [42] },
  ))
  const request_path = last_reply(bus).body[0]
  await deliver(bus, call(REQUEST_INTERFACE, 'Close', '', [], { path: request_path }))
  assert.equal(last_reply(bus).signature, '')
  assert.equal(responses(bus).at(-1).body[0], 1)
  pending.resolve({ body: [0, new Map()], fds: [] })
  await flush()
  assert.equal(responses(bus).length, 1)
  assert.deepEqual(bus.calls.closed_fds, [42])
})

await test('Secret.RetrieveSecret forwards the fd to the keyring backend with the registered app id', async () => {
  const seen = []
  const { bus, portal } = fixture({
    reply: (fields) => {
      seen.push(fields)
      return { body: [0, new Map()], fds: [] }
    },
  })
  await portal.start()
  await deliver(bus, call(
    'org.freedesktop.host.portal.Registry',
    'Register',
    'sa{sv}',
    ['com.google.Chrome', new Map()],
    { sender: ':1.46' },
  ))
  assert.equal(last_reply(bus).signature, '')
  const options = new Map([['handle_token', { signature: 's', value: '0DE74055' }]])
  await deliver(bus, call(
    'org.freedesktop.portal.Secret',
    'RetrieveSecret',
    'ha{sv}',
    [0, options],
    { sender: ':1.46', fds: [42] },
  ))
  await flush()
  assert.equal(last_reply(bus).signature, 'o')
  assert.deepEqual(last_reply(bus).body, ['/org/freedesktop/portal/desktop/request/1_46/0DE74055'])
  assert.equal(seen.length, 1)
  assert.equal(seen[0].destination, SECRET_SERVICE)
  assert.equal(seen[0].path, SECRET_BACKEND_PATH)
  assert.equal(seen[0].interface, SECRET_BACKEND_INTERFACE)
  assert.equal(seen[0].member, 'RetrieveSecret')
  assert.equal(seen[0].signature, 'osha{sv}')
  assert.deepEqual(seen[0].body, [
    '/org/freedesktop/portal/desktop/request/1_46/0DE74055',
    'com.google.Chrome',
    0,
    options,
  ])
  assert.deepEqual(seen[0].fds, [42])
  assert.equal(seen[0].timeout, 120000)
  assert.equal(responses(bus).at(-1).body[0], 0)
  assert.deepEqual(bus.calls.closed_fds, [42])
})

await test('Secret failure responds code 2 and still closes the received fd', async () => {
  const { bus, portal } = fixture({ reply: () => new Error('keyring busy') })
  await portal.start()
  await deliver(bus, call(
    'org.freedesktop.portal.Secret',
    'RetrieveSecret',
    'ha{sv}',
    [0, new Map()],
    { sender: ':1.46', fds: [42] },
  ))
  await flush()
  assert.equal(responses(bus).at(-1).body[0], 2)
  assert.deepEqual(bus.calls.closed_fds, [42])
})

await test('Introspect serves the root, request and session XML', async () => {
  const { bus, portal } = fixture()
  await portal.start()
  await deliver(bus, call('org.freedesktop.DBus.Introspectable', 'Introspect'))
  assert.ok(last_reply(bus).body[0].includes('org.freedesktop.portal.Settings'))
  assert.ok(last_reply(bus).body[0].includes('org.freedesktop.host.portal.Registry'))
  await deliver(bus, call('org.freedesktop.DBus.Introspectable', 'Introspect', '', [], {
    path: '/org/freedesktop/portal/desktop/request/1_46/T',
  }))
  assert.ok(last_reply(bus).body[0].includes('org.freedesktop.portal.Request'))
  await deliver(bus, call('org.freedesktop.DBus.Introspectable', 'Introspect', '', [], {
    path: '/org/freedesktop/portal/desktop/session/1_46/S',
  }))
  assert.ok(last_reply(bus).body[0].includes('org.freedesktop.portal.Session'))
})

await test('start_portal reports degraded when the name is taken and releases on close', async () => {
  const bus = fake_bus({ code: 3 })
  const statuses = []
  let ready = 0
  const handle = await start_portal(
    { status: (text) => statuses.push(text), ready: () => { ready += 1 }, log: () => {} },
    { bus, portal: {}, now: () => 0 },
  )
  assert.equal(handle.status().owned, false)
  assert.equal(ready, 1)
  assert.equal(statuses.at(-1), 'portal degraded: no bus')
  await handle.close()
})

await test('start_portal owns the portal name and releases it on close', async () => {
  const bus = fake_bus({ code: 1 })
  const handle = await start_portal({ log: () => {} }, { bus, portal: {}, now: () => 0 })
  assert.equal(handle.status().owned, true)
  await handle.close()
  assert.deepEqual(bus.calls.release_name, [PORTAL_NAME])
})

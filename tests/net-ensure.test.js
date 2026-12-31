// net ensure — best-effort activation over a fake NetworkManager bus,
// including user:* permissions and agent-owned PSKs.

import { assert, test } from 'test:runner'
import { ensure_network, current_identity } from '../src/net/ensure.js'
import {
  candidate_profiles,
  merge_secrets,
  parse_connection,
  permission_allowed,
  store_psk,
} from '../src/net/profiles.js'
import {
  active_connection,
  active_path,
  calls,
  dbus_error,
  device_path,
  fake_bus,
  manager,
  NM,
  NM_PATH,
  profile_path,
  secrets_reply,
  SETTINGS_CONN,
  variant,
  wifi_bus,
  wifi_settings,
  WIFI_SECURITY,
  wired_bus,
  wired_settings,
} from './net-ensure-helpers.js'

const AWT = Object.freeze({ uid: 1000, user: 'awt' })
const ROOT = Object.freeze({ uid: 0, user: 'root' })
const BOB = Object.freeze({ uid: 1001, user: 'bob' })
const fast = Object.freeze({ activation_timeout_ms: 0 })

await test('a wired autoconnect profile activates on its matching device', async () => {
  const bus = wired_bus()
  const result = await ensure_network({ bus, identity: AWT, ...fast })
  assert.equal(result.ok, true)
  assert.equal(result.status, 'activated')
  assert.equal(result.profile.id, 'Wired')
  assert.equal(result.secret, 'none')
  const activate = calls(bus, 'ActivateConnection')[0]
  assert.deepEqual(activate.body, [profile_path(1), device_path(1), '/'])
  assert.equal(activate.signature, 'ooo')
})

await test('a user:awt profile with an agent-owned PSK stores the secret before activating', async () => {
  const bus = wifi_bus({
    responses: {
      GetSecrets: () => secrets_reply('glitter-secret'),
    },
  })
  const result = await ensure_network({ bus, identity: AWT, ...fast })
  assert.equal(result.ok, true)
  assert.equal(result.status, 'activated')
  assert.equal(result.secret, 'stored')
  const secrets = calls(bus, 'GetSecrets')[0]
  assert.equal(secrets.path, profile_path(1))
  assert.equal(secrets.interface, SETTINGS_CONN)
  assert.equal(secrets.signature, 's')
  assert.deepEqual(secrets.body, [WIFI_SECURITY])
  const update = calls(bus, 'Update')[0]
  assert.equal(update.path, profile_path(1))
  const security = update.body[0].get(WIFI_SECURITY)
  assert.deepEqual(security.get('psk'), { signature: 's', value: 'glitter-secret' })
  assert.deepEqual(security.get('psk-flags'), { signature: 'u', value: 0 })
  assert.deepEqual(calls(bus, 'ActivateConnection')[0].body, [profile_path(1), device_path(1), '/'])
})

await test('a stored PSK on an agent-owned profile is persisted without asking GetSecrets', async () => {
  const bus = wifi_bus({
    profile: wifi_settings({
      id: 'GlitterForce',
      uuid: 'uuid-glitter',
      permissions: ['user:awt'],
      psk: 'glitter-secret',
      psk_flags: 1,
    }),
  })
  const result = await ensure_network({ bus, identity: AWT, ...fast })
  assert.equal(result.ok, true)
  assert.equal(result.secret, 'stored')
  assert.equal(calls(bus, 'GetSecrets').length, 0)
  assert.equal(calls(bus, 'Update').length, 1)
})

await test('connection.permissions user:awt accepts the awt session and root, but skips other users', async () => {
  for (const identity of [AWT, ROOT]) {
    const bus = wifi_bus({ responses: { GetSecrets: () => secrets_reply('pw') } })
    const result = await ensure_network({ bus, identity, ...fast })
    assert.equal(result.ok, true, JSON.stringify(result))
  }
  const by_uid = wifi_bus({
    profile: wifi_settings({ permissions: ['user:1000'], psk: null, psk_flags: 1 }),
    responses: { GetSecrets: () => secrets_reply('pw') },
  })
  assert.equal((await ensure_network({ bus: by_uid, identity: { uid: 1000, user: '' }, ...fast })).ok, true)
  const bus = wifi_bus({ responses: { GetSecrets: () => secrets_reply('pw') } })
  const denied = await ensure_network({ bus, identity: BOB, ...fast })
  assert.equal(denied.ok, false)
  assert.deepEqual(denied.skipped, [{ path: profile_path(1), id: 'GlitterForce', reason: 'permission' }])
  assert.equal(calls(bus, 'GetSecrets').length, 0)
  assert.equal(calls(bus, 'ActivateConnection').length, 0)
})

await test('an already connected restricted link is opened so it survives session logout', async () => {
  const p = profile_path(1)
  const d = device_path(1)
  const a = active_path(1)
  const bus = fake_bus({
    properties: new Map([
      [NM_PATH, manager({ Devices: [d], ActiveConnections: [a], PrimaryConnection: a, State: 70 })],
      [d, device_path(1)],
      [a, active_connection({ Type: '802-11-wireless', State: 2 })],
    ]),
    profiles: new Map([[p, wifi_settings({ permissions: ['user:awt'], psk_flags: 0 })]]),
  })
  const result = await ensure_network({ bus, identity: AWT, ...fast })
  assert.equal(result.ok, true)
  assert.equal(result.status, 'already-active')
  assert.equal(result.active, a)
  assert.equal(result.stabilized.changed, true)
  assert.deepEqual(result.stabilized.permissions, ['user:awt'])
  assert.equal(calls(bus, 'ActivateConnection').length, 0)
  const update = calls(bus, 'Update')[0]
  assert.equal(update.path, p)
  assert.equal(update.body[0].get('connection').has('permissions'), false)
})

await test('stabilizing a restricted active Wi-Fi link preserves the saved PSK from GetSecrets', async () => {
  const p = profile_path(1)
  const d = device_path(1)
  const a = active_path(1)
  const bus = fake_bus({
    properties: new Map([
      [NM_PATH, manager({ Devices: [d], ActiveConnections: [a], PrimaryConnection: a, State: 70 })],
      [d, device_path(1)],
      [a, active_connection({ Type: '802-11-wireless', State: 2 })],
    ]),
    profiles: new Map([[p, wifi_settings({ permissions: ['user:awt'], psk: null, psk_flags: 1 })]]),
    responses: { GetSecrets: () => secrets_reply('glitter-secret') },
  })
  const result = await ensure_network({ bus, identity: AWT, ...fast })
  assert.equal(result.ok, true)
  assert.equal(result.status, 'already-active')
  assert.equal(result.stabilized.changed, true)
  const secrets = calls(bus, 'GetSecrets')[0]
  assert.equal(secrets.path, p)
  assert.deepEqual(secrets.body, [WIFI_SECURITY])
  const update = calls(bus, 'Update')[0]
  assert.equal(update.path, p)
  assert.equal(update.body[0].get('connection').has('permissions'), false)
  const security = update.body[0].get(WIFI_SECURITY)
  assert.deepEqual(security.get('psk'), { signature: 's', value: 'glitter-secret' })
  assert.deepEqual(security.get('psk-flags'), { signature: 'u', value: 0 })
  assert.deepEqual(security.get('key-mgmt'), { signature: 's', value: 'wpa-psk' })
})

await test('stabilizing an active Wi-Fi link persists an inline agent-owned PSK with psk-flags 0', async () => {
  const p = profile_path(1)
  const d = device_path(1)
  const a = active_path(1)
  const bus = fake_bus({
    properties: new Map([
      [NM_PATH, manager({ Devices: [d], ActiveConnections: [a], PrimaryConnection: a, State: 70 })],
      [d, device_path(1)],
      [a, active_connection({ Type: '802-11-wireless', State: 2 })],
    ]),
    profiles: new Map([[p, wifi_settings({ permissions: ['user:awt'], psk: 'stored-secret', psk_flags: 1 })]]),
  })
  const result = await ensure_network({ bus, identity: AWT, ...fast })
  assert.equal(result.ok, true)
  assert.equal(result.stabilized.changed, true)
  assert.equal(calls(bus, 'GetSecrets').length, 0)
  const security = calls(bus, 'Update')[0].body[0].get(WIFI_SECURITY)
  assert.deepEqual(security.get('psk'), { signature: 's', value: 'stored-secret' })
  assert.deepEqual(security.get('psk-flags'), { signature: 'u', value: 0 })
})

await test('an already connected open link is left untouched', async () => {
  const p = profile_path(1)
  const d = device_path(1)
  const a = active_path(1)
  const bus = fake_bus({
    properties: new Map([
      [NM_PATH, manager({ Devices: [d], ActiveConnections: [a], PrimaryConnection: a, State: 70 })],
      [d, device_path(1)],
      [a, active_connection({ Type: '802-11-wireless', State: 2 })],
    ]),
    profiles: new Map([[p, wifi_settings({ psk_flags: 0 })]]),
  })
  const result = await ensure_network({ bus, identity: AWT, ...fast })
  assert.equal(result.ok, true)
  assert.equal(result.status, 'already-active')
  assert.equal(result.stabilized.changed, false)
  assert.equal(calls(bus, 'Update').length, 0)
})

await test('an agent-owned PSK falls back to a temporary secret agent when Update is refused', async () => {
  const p = profile_path(1)
  const a = active_path(2)
  const bus = wifi_bus({
    responses: {
      GetSecrets: () => secrets_reply('glitter-secret'),
      Update: () => dbus_error(`${NM}.Error.PermissionDenied`, 'cannot modify'),
      Properties: () => [variant('u', 2)],
      ActivateConnection: async (request, bus) => {
        await bus.secret_agent_call('GetSecrets', [p, p, WIFI_SECURITY, [], 0])
        return [a]
      },
    },
  })
  const result = await ensure_network({ bus, identity: AWT, activation_timeout_ms: 100, poll_ms: 1 })
  assert.equal(result.ok, true)
  assert.equal(result.status, 'activated')
  assert.equal(result.secret, 'agent')
  const register = calls(bus, 'Register')[0]
  assert.equal(register.path, '/org/freedesktop/NetworkManager/AgentManager')
  assert.equal(register.interface, 'org.freedesktop.NetworkManager.AgentManager')
  assert.equal(register.signature, 's')
  assert.equal(calls(bus, 'Unregister').length, 1)
  await Promise.resolve()
  const reply = bus.sent.find((entry) => entry.type === 'method_return' && entry.signature === 'a{sa{sv}}')
  assert.ok(reply !== undefined)
  assert.deepEqual(
    reply.body[0].get(WIFI_SECURITY).get('psk'),
    { signature: 's', value: 'glitter-secret' },
  )
})

await test('an unresolved agent-owned PSK still attempts activation and reports the failure', async () => {
  const bus = wifi_bus({
    responses: {
      GetSecrets: () => dbus_error(`${NM}.Error.NoSecrets`, 'no secrets'),
      ActivateConnection: () => dbus_error(`${NM}.Error.NoSecrets`, 'no secrets'),
    },
  })
  const result = await ensure_network({ bus, identity: AWT, ...fast })
  assert.equal(result.ok, false)
  assert.equal(result.status, 'failed')
  assert.equal(calls(bus, 'Update').length, 0)
  assert.equal(calls(bus, 'ActivateConnection').length, 1)
  assert.equal(result.errors.length, 1)
  assert.ok(result.errors[0].message.includes('no secrets'))
  assert.equal(result.attempted.length, 1)
})

await test('a missing system bus is an unavailable result, never a throw', async () => {
  const result = await ensure_network({
    connect_bus: async () => new Error('no system bus'),
    identity: AWT,
    ...fast,
  })
  assert.equal(result.ok, false)
  assert.equal(result.status, 'unavailable')
  assert.equal(result.errors[0].message, 'no system bus')
})

await test('permission, profile and candidate helpers keep the policy explicit', () => {
  assert.equal(permission_allowed([], AWT), true)
  assert.equal(permission_allowed(['user:awt'], AWT), true)
  assert.equal(permission_allowed(['user:1000'], AWT), true)
  assert.equal(permission_allowed(['user:awt'], BOB), false)
  assert.equal(permission_allowed(['user:awt'], ROOT), true)
  const wired = parse_connection('/p1', wired_settings())
  const wifi = parse_connection('/p2', wifi_settings({ permissions: ['user:awt'], psk: null, psk_flags: 1 }))
  const manual = parse_connection('/p3', wifi_settings({ autoconnect: false }))
  const vpn = parse_connection('/p4', new Map([['connection', new Map([['type', variant('s', 'vpn')]])]]))
  assert.equal(wired.is_wired, true)
  assert.equal(wifi.is_wifi, true)
  assert.equal(wifi.agent_owned_psk, true)
  assert.equal(wifi.psk_flags & 1, 1)
  assert.deepEqual(wifi.permissions, ['user:awt'])
  assert.deepEqual(
    candidate_profiles([wifi, manual, vpn, wired]).map((profile) => profile.path),
    ['/p1', '/p2'],
  )
  const stored = store_psk(wifi.raw, 'pw')
  assert.deepEqual(stored.get(WIFI_SECURITY).get('psk'), { signature: 's', value: 'pw' })
  assert.deepEqual(stored.get(WIFI_SECURITY).get('psk-flags'), { signature: 'u', value: 0 })
  const merged = merge_secrets(wifi.raw, new Map([
    [WIFI_SECURITY, new Map([['psk', variant('s', 'saved')], ['wep-key0', variant('s', 'extra')]])],
  ]))
  assert.deepEqual(merged.get(WIFI_SECURITY).get('psk'), { signature: 's', value: 'saved' })
  assert.deepEqual(merged.get(WIFI_SECURITY).get('psk-flags'), { signature: 'u', value: 0 })
  assert.deepEqual(merged.get(WIFI_SECURITY).get('key-mgmt'), { signature: 's', value: 'wpa-psk' })
  assert.deepEqual(merged.get(WIFI_SECURITY).get('wep-key0'), { signature: 's', value: 'extra' })
})

await test('the default identity reads uid and resolves the name from passwd', async () => {
  const read = async (path) => {
    if (path === '/proc/self/status') return 'Name:\tjsrex\nUid:\t1000\t1000\t1000\t1000\n'
    if (path === '/etc/passwd') return 'root:x:0:0:root:/root:/bin/sh\nawt:x:1000:1000:A:/home/awt:/bin/sh\n'
    return null
  }
  const who = await current_identity(read, () => null)
  assert.deepEqual(who, { uid: 1000, user: 'awt' })
  const env_who = await current_identity(read, (key) => (key === 'USER' ? 'awt' : null))
  assert.deepEqual(env_who, { uid: 1000, user: 'awt' })
})

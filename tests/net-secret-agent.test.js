// NetworkManager secret agent — registers with AgentManager1 and replies to
// GetSecrets for the agent-owned PSK.

import { assert, test } from 'test:runner'
import {
  AGENT_MANAGER_IFACE,
  AGENT_MANAGER_PATH,
  create_secret_agent,
  SECRET_AGENT_IFACE,
  SECRET_AGENT_PATH,
} from '../src/net/secret-agent.js'
import { WIFI_SECURITY } from '../src/net/profiles.js'

const fake_bus = (overrides = {}) => {
  const calls = []
  const sent = []
  const handlers = []
  const bus = {
    calls,
    sent,
    handlers,
    async call(request) {
      calls.push(request)
      return overrides.call === undefined ? [] : overrides.call(request)
    },
    send(fields) {
      sent.push(fields)
      return Promise.resolve()
    },
    on(rule, handler) {
      if (overrides.on_error === true) throw new Error('no object dispatch')
      handlers.push({ rule, handler })
      return () => {
        const index = handlers.indexOf(handlers.find((entry) => entry.handler === handler))
        if (index >= 0) handlers.splice(index, 1)
      }
    },
  }
  return bus
}

await test('the agent registers on AgentManager1 and serves a PSK to GetSecrets', async () => {
  const bus = fake_bus()
  const agent = create_secret_agent({ bus, psk: 'glitter-secret' })
  assert.equal(await agent.start(), true)
  const rule = bus.handlers[0].rule
  assert.deepEqual(rule, { type: 'method_call', path: SECRET_AGENT_PATH, interface: SECRET_AGENT_IFACE })
  assert.deepEqual(bus.calls[0], {
    destination: 'org.freedesktop.NetworkManager',
    path: AGENT_MANAGER_PATH,
    interface: AGENT_MANAGER_IFACE,
    member: 'Register',
    signature: 's',
    body: ['dominux'],
  })
  await bus.handlers[0].handler({
    sender: ':1.4',
    serial: 9,
    member: 'GetSecrets',
    body: ['/org/freedesktop/NetworkManager/Settings/1', '/org/freedesktop/NetworkManager/Settings/1', WIFI_SECURITY, [], 0],
  })
  const reply = bus.sent[0]
  assert.equal(reply.type, 'method_return')
  assert.equal(reply.destination, ':1.4')
  assert.equal(reply.replySerial, 9)
  assert.equal(reply.signature, 'a{sa{sv}}')
  assert.deepEqual(reply.body[0].get(WIFI_SECURITY).get('psk'), { signature: 's', value: 'glitter-secret' })
  await agent.stop()
  assert.equal(bus.calls.at(-1).member, 'Unregister')
  assert.equal(bus.handlers.length, 0)
})

await test('the agent answers CancelGetSecrets and Save/DeleteSecrets and rejects unknown methods', async () => {
  const bus = fake_bus()
  const agent = create_secret_agent({ bus, psk: 'pw' })
  assert.equal(await agent.start(), true)
  const handle = bus.handlers[0].handler
  await handle({ sender: ':1.4', serial: 1, member: 'CancelGetSecrets', body: ['/p', WIFI_SECURITY] })
  await handle({ sender: ':1.4', serial: 2, member: 'SaveSecrets', body: ['/p', '/p', new Map()] })
  await handle({ sender: ':1.4', serial: 3, member: 'DeleteSecrets', body: ['/p', '/p', new Map()] })
  await handle({ sender: ':1.4', serial: 4, member: 'Nope', body: [] })
  assert.equal(bus.sent[0].signature, '')
  assert.deepEqual(bus.sent[0].body, [])
  assert.equal(bus.sent[2].signature, '')
  assert.equal(bus.sent[3].type, 'error')
  assert.equal(bus.sent[3].errorName, 'org.freedesktop.DBus.Error.UnknownMethod')
  const wrong = handle({
    sender: ':1.4',
    serial: 5,
    member: 'GetSecrets',
    body: ['/p', '/p', '802-3-ethernet', [], 0],
  })
  assert.equal(wrong instanceof Promise, true)
  await wrong
  assert.equal(bus.sent[4].body[0].size, 0)
})

await test('an unsupported bus or a refused registration surfaces an Error value', async () => {
  const bus = fake_bus({ on_error: true })
  const agent = create_secret_agent({ bus, psk: 'pw' })
  const started = await agent.start()
  assert.equal(started instanceof Error, true)

  const refused = fake_bus({
    call: (request) =>
      request.member === 'Register' ? new Error(`${AGENT_MANAGER_IFACE}: denied`) : [],
  })
  const denied = await create_secret_agent({ bus: refused, psk: 'pw' }).start()
  assert.equal(denied instanceof Error, true)
  assert.equal(refused.handlers.length, 0)
})

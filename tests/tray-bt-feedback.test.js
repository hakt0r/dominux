// bt feedback — connecting returns to the menu immediately and exposes the
// connecting state while the BlueZ call is still in flight.

import { assert, test } from 'test:runner'
import { create_bt } from '../src/tray/bt/index.js'
import { DEVICE_IFACE } from '../src/tray/bt/bluez.js'
import { by_action, create_bus, KEYBOARD, setup } from './tray-bt-helpers.js'

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

await test('device connect does not block the menu action on the in-flight D-Bus call', async () => {
  const bus = create_bus()
  const connect_calls = []
  let release = null
  const original_call = bus.call
  bus.call = async (request) => {
    if (request.interface === DEVICE_IFACE && request.member === 'Connect') {
      connect_calls.push(request)
      return new Promise((resolve) => {
        release = resolve
      })
    }
    return original_call(request)
  }
  const { provider } = await setup({ bus, prompt_wait_ms: 500 })
  const started = Date.now()
  const result = await Promise.race([
    provider.act(`device:${KEYBOARD}:connect`),
    new Promise((resolve) => setTimeout(() => resolve('blocked'), 100)),
  ])
  assert.notEqual(result, 'blocked', 'act returned without waiting for the prompt timeout or Connect reply')
  assert.ok(Date.now() - started < 100)
  await settle()
  const calls = connect_calls.length
  assert.ok(calls >= 1, 'the connect job reached the backend')
  const row = by_action(provider.menu(), `device:${KEYBOARD}:connect`) ?? by_action(provider.menu(), `device:${KEYBOARD}:disconnect`)
  assert.ok(row !== undefined, 'the device row stays visible while the job runs')
  assert.ok(row.detail === 'connecting' || row.detail.includes('connecting'), `expected progress, got ${row.detail}`)
  release?.([])
})

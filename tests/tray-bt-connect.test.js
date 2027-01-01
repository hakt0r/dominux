import { assert, test } from 'test:runner'
import { DEVICE_IFACE } from '../src/tray/bt/bluez.js'
import { by_more, KEYBOARD, named, setup, settle } from './tray-bt-helpers.js'

await test('a terminal BlueZ connect failure fails the device row without waiting for the pair deadline', async () => {
  const failure = {
    key: `${DEVICE_IFACE}.Connect`,
    error: named('org.bluez.Error.Failed', 'br-connection-unknown'),
  }
  const { bus, provider } = await setup({ failures: [failure] })
  await provider.act(`device:${KEYBOARD}:connect`)
  await settle()
  await settle()
  const row = by_more(provider.menu(), `bt:more:${KEYBOARD}`)
  assert.equal(row.detail, 'failed: br-connection-unknown')
  assert.equal(row.tone, 'bad')
  assert.equal(row.pending, undefined)
  assert.equal(bus.calls.filter((request) => request.member === 'Connect').length, 1)
})

// tray-popup — the JS half of the WebKit popup: message parsing, the native
// adapter's sequencing and the registry⇄popup host. A fake native stands in for
// libdominux.so, so this file never loads the shim or touches X11.

import { create_popup } from '../src/tray/popup.js'
import { create_host } from '../src/tray/host.js'
import { create_provider, item, menu, section } from '../src/tray/provider.js'
import { create_registry } from '../src/tray/registry.js'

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
    menu: () =>
      menu({ title: 'Bluetooth', width: 280, sections: [section('', [item({ action: 'scan', label: 'Scan' })])] }),
    act: async (action) => seen.push(`bt:${action}`),
  })

const host_fixture = (options = {}) => {
  const native = fake_native()
  const seen = []
  const registry = create_registry([net_provider(seen), bt_provider(seen)])
  const host = create_host({ registry, popup: create_popup({ native }), ...options })
  return { native, seen, registry, host }
}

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

export {
  bt_provider,
  fake_frames,
  fake_native,
  host_fixture,
  kinds,
  last_call,
  net_provider,
  open_call,
  open_popup,
  with_frames,
}

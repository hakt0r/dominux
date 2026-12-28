// tray-host — the scaled menu geometry and the host's prefetch contract. A fake
// registry and a fake popup stand in for the daemon and WebKit.

import { create_host } from '../src/tray/host.js'
import { item, menu, section } from '../src/tray/provider.js'

const net_model = () =>
  menu({ title: 'Network', sections: [section('Wi-Fi', [item({ action: 'toggle', label: 'Wi-Fi' })])] })

const bt_model = () =>
  menu({ title: 'Bluetooth', width: 280, sections: [section('', [item({ action: 'scan', label: 'Scan' })])] })

const fixture_model = () =>
  menu({
    title: 'Network',
    footer: 'nmcli',
    sections: [section('Wi-Fi', [item({ label: 'a' }), item({ label: 'b' })])],
  })

const with_title = (model, title) => menu({ ...model, title })

const fake_popup = () => {
  const calls = []
  const inbox = []
  const handle = () => ({
    async update(document) {
      calls.push(['update', document])
      return true
    },
    async move(box) {
      calls.push(['move', box])
      return true
    },
    async poll() {
      return inbox.shift() ?? null
    },
    async close() {
      calls.push(['close'])
      return true
    },
  })
  return {
    calls,
    inbox,
    async open(box) {
      calls.push(['open', box])
      return handle()
    },
    async prefetch(document, width, height) {
      calls.push(['prefetch', document, width, height])
      return true
    },
  }
}

const fake_registry = () => ({
  menu: (id) => (id === 'net' ? net_model() : id === 'bt' ? bt_model() : null),
  act: async () => true,
})

const kind_calls = (popup, kind) => popup.calls.filter(([name]) => name === kind)

const host_of = (popup, milli) => create_host({ registry: fake_registry(), popup, milli })
const host_on = (popup, milli, screen) => create_host({ registry: fake_registry(), popup, milli, screen })

const without_seq = (document) => document.replace(/window\.__dominux_seq=\d+/, 'window.__dominux_seq=0')

export {
  bt_model,
  fake_popup,
  fake_registry,
  fixture_model,
  host_of,
  host_on,
  kind_calls,
  net_model,
  with_title,
  without_seq,
}

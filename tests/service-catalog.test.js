import { assert, test } from 'test:runner'
import { BY_NAME, CATALOG, PROVIDES } from '../tools/service/catalog/index.js'
import { normalize } from '../src/service/definition.js'
import { WORKER_NAMES, WORKERS } from '../src/subsystems/index.js'
import { COMPONENTS, packages_for } from '../tools/session/components.js'
import { BUILTIN } from '../tools/session/profile.js'

const dispatch_path = new URL('../tools/cli/dispatch.js', import.meta.url).pathname

const read_text = async (path) => {
  const { readFile } = await import('rt:io')
  return readFile(path, { encoding: 'utf8' })
}

await test('every catalog entry normalizes and names/sockets are unique', () => {
  const names = new Set()
  const errors = []
  for (const raw of CATALOG) {
    const result = normalize(raw)
    if (!result.ok) errors.push(`${raw.name}: ${JSON.stringify(result.errors)}`)
    if (names.has(raw.name)) errors.push(`duplicate ${raw.name}`)
    names.add(raw.name)
    const sockets = (raw.sockets ?? []).map((socket) => socket.name)
    assert.equal(new Set(sockets).size, sockets.length, `${raw.name} socket names`)
  }
  assert.deepEqual(errors, [])
  assert.equal(Object.keys(BY_NAME).length, CATALOG.length)
  assert.equal(PROVIDES.dbus, 'dbus')
  assert.equal(PROVIDES.bluez, 'bluetooth')
  assert.equal(PROVIDES.pulse, 'audio')
})

await test('every builtin exec key exists in the static WORKERS map', () => {
  for (const raw of CATALOG) {
    if (raw.exec?.builtin === undefined) continue
    assert.ok(Object.hasOwn(WORKERS, raw.exec.builtin), `${raw.name} worker ${raw.exec.builtin}`)
    assert.equal(typeof WORKERS[raw.exec.builtin], 'function')
  }
  assert.deepEqual(WORKER_NAMES, ['dbus', 'audio', 'bluetooth', 'notify', 'portal', 'sni', 'mesh'])
})

await test('the CLI loader table keeps the worker and subsystem CLI reachable', async () => {
  const text = await read_text(dispatch_path)
  assert.ok(text.includes("() => import('./service.js')"))
  assert.ok(text.includes("() => import('./subsystem.js')"))
})

await test('catalog records carry the specified control sockets, capabilities and readiness', () => {
  assert.deepEqual(BY_NAME.notify.sockets.map((socket) => socket.path), ['notify/control'])
  assert.deepEqual(BY_NAME.sni.sockets.map((socket) => socket.path), ['sni/control'])
  assert.ok(BY_NAME.bluetooth.capabilities.includes('CAP_NET_BIND_SERVICE'))
  assert.equal(BY_NAME.bluetooth.scope, 'system')
  assert.equal(BY_NAME.bluetooth.readyBus, 'system')
  assert.equal(BY_NAME['dbus-system'].ready, 'notify')
  assert.equal(BY_NAME.wayland.kind, 'inproc')
  assert.equal(BY_NAME.wayland.exec, null)
  assert.equal(BY_NAME.portal.exec.builtin, 'portal')
  assert.equal(BY_NAME.portal.prefer, 'builtin')
  assert.equal(BY_NAME.portal.readyName, 'org.freedesktop.portal.Desktop')
})

await test('legacy component ids map to catalog definitions and packages stay intact', () => {
  const expected = {
    wm: 'wm',
    launcher: 'launcher',
    dbus: 'dbus',
    sound: 'audio',
    portal: 'portal',
    secrets: 'secrets',
    wallpaper: 'wallpaper',
  }
  for (const [component, service] of Object.entries(expected)) {
    assert.ok(COMPONENTS[component] !== undefined, `${component} component exists`)
    assert.equal(BY_NAME[service].component, component)
  }
  assert.deepEqual(packages_for('portal', 'debian'), [])
  for (const component of ['wm', 'launcher', 'dbus', 'sound', 'secrets', 'wallpaper']) {
    assert.ok(packages_for(component, 'debian').length > 0, `${component} packages`)
  }
})

await test('profiles carry a services map that preserves explicit choices', () => {
  assert.deepEqual(BUILTIN.dominux.services, {})
  assert.deepEqual(BUILTIN.minimal.services, {})
})

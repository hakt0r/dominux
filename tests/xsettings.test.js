// xsettings — the _XSETTINGS_S0 payload, window, selection and notifications.

import { assert, test } from 'test:runner'
import { create_state } from '../src/server/state.js'
import { create_client } from '../src/server/connection.js'
import { get_property } from 'rt:x11/server/properties.js'
import { get_owner } from 'rt:x11/server/selections.js'
import { create_xsettings } from '../src/server/xsettings.js'

const PROPERTY_CHANGE = 1 << 22
const SETTINGS_ATOM = '_XSETTINGS_SETTINGS'

const pad4 = (size) => (size + 3) & ~3
const u16 = (bytes, at) => bytes[at] | (bytes[at + 1] << 8)
const u32 = (bytes, at) => (bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24)) >>> 0
const text = (bytes, at, length) => new TextDecoder().decode(bytes.subarray(at, at + length))

const read_string_setting = (bytes, at) => {
  const length = u32(bytes, at)
  return { value: text(bytes, at + 4, length), at: at + 4 + pad4(length) }
}

const read_setting = (bytes, at) => {
  const kind = bytes[at]
  const name_length = u16(bytes, at + 2)
  const name = text(bytes, at + 4, name_length)
  const serial = u32(bytes, at + 4 + pad4(name_length))
  const value_at = at + 8 + pad4(name_length)
  if (kind === 0) return { name, kind, serial, value: u32(bytes, value_at), at: value_at + 4 }
  const { value, at: after } = read_string_setting(bytes, value_at)
  return { name, kind, serial, value, at: after }
}

const parse = (bytes) => {
  const count = u32(bytes, 8)
  const settings = []
  let at = 12
  for (let index = 0; index < count; index++) {
    const setting = read_setting(bytes, at)
    settings.push(setting)
    at = setting.at
  }
  return {
    byteOrder: bytes[0],
    unused: bytes[1],
    pads: [bytes[2], bytes[3]],
    serial: u32(bytes, 4),
    count,
    settings,
    end: at,
  }
}

const settings_window = (state) => {
  const atom = state.atoms.intern(SETTINGS_ATOM)
  return [...state.resources.values()].find((record) => record.properties?.has(atom)) ?? null
}

const masked_client = (state, window, mask) => {
  const client = create_client(state, -1, 'xsettings-test')
  window.attributes.eventMasks.set(client.id, mask)
  return client
}

await test('bytes encodes the header and all nine settings in order', () => {
  const xsettings = create_xsettings({ state: create_state({ width: 100, height: 100 }) })
  const bytes = xsettings.bytes({ milli: 1500, dpi: 144 })
  const parsed = parse(bytes)
  assert.equal(parsed.byteOrder, 0, 'LSBFirst')
  assert.deepEqual(parsed.pads, [0, 0])
  assert.equal(parsed.unused, 0)
  assert.equal(parsed.count, 9)
  assert.equal(parsed.end, bytes.length, 'the payload has no trailing slack')
  assert.deepEqual(parsed.settings.map((setting) => setting.name), [
    'Gdk/WindowScalingFactor',
    'Gdk/UnscaledDPI',
    'Xft/DPI',
    'Xft/Antialias',
    'Xft/Hinting',
    'Xft/HintStyle',
    'Xft/RGBA',
    'Gtk/CursorThemeSize',
    'Net/IconThemeName',
  ])
})

await test('bytes encodes integer and string values to spec', () => {
  const xsettings = create_xsettings()
  const parsed = parse(xsettings.bytes({ milli: 1500, dpi: 144 }))
  const value = (name) => parsed.settings.find((setting) => setting.name === name).value
  const kind = (name) => parsed.settings.find((setting) => setting.name === name).kind
  assert.equal(value('Gdk/WindowScalingFactor'), 2)
  assert.equal(value('Gdk/UnscaledDPI'), 96 * 1024)
  assert.equal(value('Xft/DPI'), 144 * 1024)
  assert.equal(value('Xft/Antialias'), 1)
  assert.equal(value('Xft/Hinting'), 1)
  assert.equal(value('Xft/HintStyle'), 'hintslight')
  assert.equal(value('Xft/RGBA'), 'rgb')
  assert.equal(value('Gtk/CursorThemeSize'), 36)
  assert.equal(value('Net/IconThemeName'), 'Adwaita')
  assert.deepEqual(parsed.settings.map((setting) => setting.kind), [0, 0, 0, 0, 0, 1, 1, 0, 1])
  assert.equal(kind('Xft/RGBA'), 1)
})

await test('every setting carries the payload serial', () => {
  const parsed = parse(create_xsettings().bytes({ milli: 1000, dpi: 96 }))
  assert.deepEqual(parsed.settings.map((setting) => setting.serial), new Array(9).fill(parsed.serial))
})

await test('two applies bump the serial, even with unchanged values', () => {
  const state = create_state({ width: 100, height: 100 })
  const xsettings = create_xsettings({ state })
  const scale = { milli: 1500, dpi: 144 }
  xsettings.apply(scale)
  const first = parse(xsettings.bytes(scale)).serial
  xsettings.apply(scale)
  const second = parse(xsettings.bytes(scale)).serial
  assert.equal(second, first + 1, 'the serial advances per apply')
})

await test('apply reports whether the scale changed', () => {
  const state = create_state({ width: 100, height: 100 })
  const xsettings = create_xsettings({ state })
  assert.equal(xsettings.apply({ milli: 1000, dpi: 96 }), true, 'the first apply is a change')
  assert.equal(xsettings.apply({ milli: 1000, dpi: 96 }), false, 'a repeat is not')
  assert.equal(xsettings.apply({ milli: 1500, dpi: 144 }), true, 'a new scale is')
})

await test('apply reuses one unmapped 1x1 override-redirect settings window', () => {
  const state = create_state({ width: 100, height: 100 })
  const xsettings = create_xsettings({ state })
  xsettings.apply({ milli: 1000, dpi: 96 })
  const window = settings_window(state)
  xsettings.apply({ milli: 2000, dpi: 192 })
  assert.equal(settings_window(state).id, window.id, 'the same window is reused')
  assert.deepEqual([window.width, window.height], [1, 1])
  assert.equal(window.mapped, false)
  assert.equal(window.attributes.overrideRedirect, true)
  assert.equal(window.parent, state.screen.root)
  assert.equal(state.resources.get(state.screen.root).children.includes(window.id), false)
})

await test('apply owns the _XSETTINGS_S0 selection on the settings window', () => {
  const state = create_state({ width: 100, height: 100 })
  const xsettings = create_xsettings({ state })
  xsettings.apply({ milli: 1000, dpi: 96 })
  const record = get_owner(state, state.atoms.intern('_XSETTINGS_S0'))
  assert.equal(record.owner, settings_window(state).id)
})

await test('apply stores _XSETTINGS_SETTINGS as an 8-bit property on the window', () => {
  const state = create_state({ width: 100, height: 100 })
  const xsettings = create_xsettings({ state })
  xsettings.apply({ milli: 1500, dpi: 144 })
  const atom = state.atoms.intern(SETTINGS_ATOM)
  const property = get_property(settings_window(state), atom)
  assert.equal(property.type, atom)
  assert.equal(property.format, 8)
  assert.deepEqual([...property.data], [...xsettings.bytes({ milli: 1500, dpi: 144 })])
})

await test('a client selecting PropertyChange gets exactly one notification', () => {
  const state = create_state({ width: 100, height: 100 })
  const xsettings = create_xsettings({ state })
  xsettings.apply({ milli: 1000, dpi: 96 })
  const window = settings_window(state)
  const client = masked_client(state, window, PROPERTY_CHANGE)
  xsettings.apply({ milli: 1500, dpi: 144 })
  assert.equal(client.out.length, 1, 'one event per apply')
  const event = client.out[0]
  const view = new DataView(event.buffer, event.byteOffset, event.byteLength)
  assert.equal(view.getUint8(0), 28, 'PropertyNotify')
  assert.equal(view.getUint32(4, true), window.id)
  assert.equal(view.getUint32(8, true), state.atoms.intern(SETTINGS_ATOM))
  assert.equal(view.getUint8(16), 0, 'a new value, not a delete')
})

await test('a client without PropertyChange gets no notification', () => {
  const state = create_state({ width: 100, height: 100 })
  const xsettings = create_xsettings({ state })
  xsettings.apply({ milli: 1000, dpi: 96 })
  const window = settings_window(state)
  const unmasked = masked_client(state, window, 1 << 17)
  xsettings.apply({ milli: 1500, dpi: 144 })
  assert.equal(unmasked.out.length, 0)
})

await test('apply is safe with zero clients', () => {
  const state = create_state({ width: 100, height: 100 })
  state.clients.length = 0
  const xsettings = create_xsettings({ state })
  assert.equal(xsettings.apply({ milli: 1500, dpi: 144 }), true)
  assert.equal(state.clients.length, 0, 'no synthetic clients appear')
})

await test('apply also writes Xft.dpi into the root RESOURCE_MANAGER', () => {
  const state = create_state({ width: 100, height: 100 })
  const xsettings = create_xsettings({ state })
  xsettings.apply({ milli: 1500, dpi: 144 })
  const root = state.resources.get(state.screen.root)
  const property = get_property(root, state.atoms.intern('RESOURCE_MANAGER'))
  assert.equal(property.type, state.atoms.intern('STRING'))
  assert.equal(property.format, 8)
  assert.equal(new TextDecoder().decode(property.data), 'Xft.dpi:\t144\n')
})

await test('Net/IconThemeName follows manager and scale overrides', () => {
  const custom = parse(create_xsettings({ iconTheme: 'Papirus' }).bytes({ milli: 1000, dpi: 96 }))
  const nameOf = (parsed) => parsed.settings.find((setting) => setting.name === 'Net/IconThemeName')
  assert.equal(nameOf(custom).value, 'Papirus')
  const env_theme = parse(
    create_xsettings({ env: { DOMINUX_ICON_THEME: 'Qogir' } }).bytes({ milli: 1000, dpi: 96 }),
  )
  assert.equal(nameOf(env_theme).value, 'Qogir')
  const scaled = parse(create_xsettings().bytes({ milli: 1000, dpi: 96, icon_theme: 'Adwaita' }))
  assert.equal(nameOf(scaled).value, 'Adwaita')
  const state = create_state({ width: 100, height: 100 })
  const manager = create_xsettings({ state })
  assert.equal(manager.apply({ milli: 1000, dpi: 96, icon_theme: 'Adwaita' }), true)
  assert.equal(manager.apply({ milli: 1000, dpi: 96, icon_theme: 'Adwaita' }), false)
  assert.equal(manager.apply({ milli: 1000, dpi: 96, icon_theme: 'Papirus' }), true)
})

await test('garbage scales and states never throw', () => {
  const stateless = create_xsettings()
  assert.equal(stateless.apply({ milli: 1500, dpi: 144 }), false)
  assert.ok(stateless.bytes(undefined) instanceof Uint8Array)
  assert.ok(stateless.bytes({ milli: 'big', dpi: null }) instanceof Uint8Array)
  const junk = create_xsettings({ state: {} })
  assert.equal(junk.apply({ milli: 1500, dpi: 144 }), false)
  assert.equal(junk.apply(null), false)
  assert.ok(junk.bytes(null) instanceof Uint8Array)
  const partial = create_xsettings({ state: create_state({ width: 100, height: 100 }) })
  const parsed = parse(partial.bytes({}))
  assert.equal(parsed.settings.find((setting) => setting.name === 'Xft/DPI').value, 96 * 1024)
})

// tray energy profiles — the PowerProfiles daemon is preferred; the ACPI
// platform_profile sysfs is a writable fallback when permissions allow.

import { assert, test } from 'test:runner'
import {
  PROFILES_IFACE,
  PROFILES_PATH,
  PROFILES_SERVICE,
  read_profiles,
  set_profile,
  watch_profiles,
} from '../src/tray/energy/profiles.js'
import { PLATFORM_PROFILE_PATH } from '../src/tray/energy/sysfs.js'

const PROPERTIES = 'org.freedesktop.DBus.Properties'

const create_bus = ({ props = null, reply = null } = {}) => {
  const calls = []
  const set_calls = []
  return {
    calls,
    set_calls,
    async get_all_properties(request) {
      calls.push({ ...request, member: 'GetAll' })
      return reply ?? props ?? new Error('fake: daemon absent')
    },
    async set_property(request) {
      set_calls.push(request)
      return undefined
    },
    on(rule, handler) {
      calls.push({ ...rule, member: `on:${rule.member}` })
      return () => {}
    },
  }
}

const variant = (value, signature) => ({ signature, value })

test('the daemon profile list and active profile are read from GetAll', async () => {
  const props = new Map([
    [
      'Profiles',
      [
        new Map([['profile', variant('power-saver', 's')]]),
        new Map([['profile', variant('balanced', 's')]]),
        new Map([['profile', variant('performance', 's')]]),
      ],
    ],
    ['ActiveProfile', 'balanced'],
  ])
  const bus = create_bus({ props })
  const profiles = await read_profiles(bus)
  assert.deepEqual(profiles, {
    available: true,
    source: 'daemon',
    active: 'balanced',
    profiles: [
      { id: 'power-saver', label: 'Power saver' },
      { id: 'balanced', label: 'Balanced' },
      { id: 'performance', label: 'Performance' },
    ],
    readonly: false,
  })
  assert.deepEqual(bus.calls[0], {
    destination: PROFILES_SERVICE,
    path: PROFILES_PATH,
    interface: PROFILES_IFACE,
    member: 'GetAll',
  })
})

test('the daemon Profiles list accepts the real capitalized Profile key', async () => {
  const props = new Map([
    [
      'Profiles',
      [
        new Map([['Profile', variant('power-saver', 's')]]),
        new Map([['Profile', variant('balanced', 's')]]),
        new Map([['Profile', variant('performance', 's')]]),
      ],
    ],
    ['ActiveProfile', 'performance'],
  ])
  const profiles = await read_profiles(create_bus({ props }))
  assert.deepEqual(profiles.profiles.map((entry) => entry.id), ['power-saver', 'balanced', 'performance'])
  assert.equal(profiles.active, 'performance')
  assert.equal(profiles.readonly, false)
})

test('set_profile writes ActiveProfile only for a known daemon profile', async () => {
  const profiles = {
    available: true,
    source: 'daemon',
    active: 'balanced',
    profiles: [{ id: 'balanced', label: 'Balanced' }, { id: 'performance', label: 'Performance' }],
    readonly: false,
  }
  const bus = create_bus()
  assert.equal(await set_profile(bus, 'performance', profiles), null)
  assert.deepEqual(bus.set_calls, [
    {
      destination: PROFILES_SERVICE,
      path: PROFILES_PATH,
      interface: PROFILES_IFACE,
      name: 'ActiveProfile',
      signature: 's',
      value: 'performance',
    },
  ])
  assert.equal((await set_profile(bus, 'turbo', profiles)).message, 'unknown profile: turbo')
  assert.equal(
    (await set_profile(bus, 'performance', { ...profiles, readonly: true })).message,
    'power profiles are read-only',
  )
})

test('a sysfs profile is written through the injected platform_profile writer', async () => {
  const written = []
  const profiles = {
    available: true,
    source: 'sysfs',
    active: 'balanced',
    profiles: [{ id: 'balanced', label: 'Balanced' }, { id: 'performance', label: 'Performance' }],
    readonly: false,
  }
  const write = async (id) => {
    written.push(id)
    return null
  }
  assert.equal(await set_profile(null, 'performance', profiles, { write }), null)
  assert.deepEqual(written, ['performance'])
  const denied = await set_profile(null, 'performance', profiles, {
    write: async () => new Error('permission denied'),
  })
  assert.equal(denied.message, 'permission denied')
  assert.equal((await set_profile(null, 'performance', profiles)).message, 'power profiles are read-only')
})

test('an absent daemon falls back to the writable platform profile', async () => {
  const bus = create_bus()
  const profiles = await read_profiles(bus, {
    read_fallback: async () => ({ current: 'balanced', choices: ['low-power', 'balanced', 'performance'] }),
  })
  assert.deepEqual(profiles, {
    available: true,
    source: 'sysfs',
    active: 'balanced',
    profiles: [
      { id: 'low-power', label: 'Low power' },
      { id: 'balanced', label: 'Balanced' },
      { id: 'performance', label: 'Performance' },
    ],
    readonly: false,
  })
})

test('a non-writable platform profile falls back read-only', async () => {
  const profiles = await read_profiles(create_bus(), {
    read_fallback: async () => ({
      current: 'balanced',
      choices: ['low-power', 'balanced', 'performance'],
      writable: false,
    }),
  })
  assert.equal(profiles.source, 'sysfs')
  assert.equal(profiles.readonly, true)
})

test('a present but empty daemon also falls back', async () => {
  const bus = create_bus({ props: new Map() })
  const profiles = await read_profiles(bus, {
    read_fallback: async () => ({ current: 'performance', choices: ['performance'] }),
  })
  assert.equal(profiles.source, 'sysfs')
  assert.equal(profiles.active, 'performance')
  assert.equal(profiles.readonly, false)
})

test('no daemon and no sysfs means no profile rows', async () => {
  const profiles = await read_profiles(create_bus(), { read_fallback: async () => null })
  assert.deepEqual(profiles, {
    available: false,
    source: 'none',
    active: '',
    profiles: [],
    readonly: true,
  })
})

test('a failing sysfs read is still an empty profile list', async () => {
  const profiles = await read_profiles(create_bus(), {
    read_fallback: async () => {
      throw new Error('EACCES')
    },
  })
  assert.equal(profiles.available, false)
  assert.deepEqual(profiles.profiles, [])
})

test('watch_profiles matches PropertiesChanged on the daemon path', () => {
  const bus = create_bus()
  watch_profiles(bus, () => null)
  assert.deepEqual(bus.calls[0], {
    type: 'signal',
    path: PROFILES_PATH,
    interface: PROPERTIES,
    member: 'on:PropertiesChanged',
  })
})

test('the sysfs platform profile is the documented ACPI path', () => {
  assert.equal(PLATFORM_PROFILE_PATH, '/sys/firmware/acpi/platform_profile')
})

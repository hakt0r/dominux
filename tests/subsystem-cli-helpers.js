const CATALOG = Object.freeze([
  {
    name: 'server',
    description: 'server',
    scope: 'session',
    kind: 'session',
    exec: { binary: 'dominux-server' },
    enabledBy: ['dominux'],
    ready: 'immediate',
    fatal: true,
  },
  {
    name: 'dbus',
    description: 'bus',
    scope: 'session',
    kind: 'daemon',
    exec: { builtin: 'dbus' },
    provides: ['dbus'],
    sockets: [{ name: 'bus', path: 'bus' }],
    enabledBy: ['dominux'],
    ready: 'notify',
  },
  {
    name: 'audio',
    description: 'sound',
    scope: 'session',
    kind: 'daemon',
    exec: { builtin: 'audio' },
    provides: ['pulse'],
    wants: ['dbus'],
    after: ['dbus'],
    enabledBy: ['dominux'],
    ready: 'notify',
  },
  {
    name: 'mesh',
    description: 'mesh',
    scope: 'user',
    kind: 'daemon',
    exec: { builtin: 'mesh' },
    enabledBy: [],
    ready: 'immediate',
  },
])

const CONTEXT = Object.freeze({
  profile: 'dominux',
  enabled: new Set(['server', 'dbus', 'audio']),
  binaries: new Set(),
  paths: new Set(),
  bundle: {},
  sockets: new Set(),
  env: {},
  nested: false,
})

const STATE = Object.freeze({
  version: 1,
  session: 'dominux-1',
  manager: 'session',
  units: {
    dbus: {
      name: 'dbus',
      active: 'active',
      sub: 'running',
      pid: 4321,
      manager: 'session',
      restarts: 0,
      lastError: null,
      exitCode: null,
      exitSignal: null,
      ready: true,
      healthy: true,
      sockets: ['bus'],
      unitPath: null,
      scope: 'session',
      description: 'bus',
      since: 1,
      readyAt: 1,
      mainPid: 4321,
    },
  },
})

const base_deps = (extra = {}) => ({ catalog: CATALOG, context: CONTEXT, state: STATE, ...extra })

const capture = async (fn) => {
  const original_log = console.log
  const original_error = console.error
  const stdout = []
  const stderr = []
  console.log = (...args) => stdout.push(args.join(' '))
  console.error = (...args) => stderr.push(args.join(' '))
  try {
    const code = await fn()
    return { code, stdout, stderr }
  } finally {
    console.log = original_log
    console.error = original_error
  }
}

export { base_deps, capture, CATALOG, CONTEXT, STATE }

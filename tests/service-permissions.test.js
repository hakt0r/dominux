import { assert, test } from 'test:runner'
import { BY_NAME } from '../tools/service/catalog/index.js'
import { normalize } from '../src/service/definition.js'
import {
  build_setpriv_argv,
  capabilities_of_mask,
  check_system_privileges,
  current_identity,
  effective_capabilities,
  has_capability,
  parse_proc_status,
  prepare_system_spawn,
  validate_privileges,
} from '../src/service/privileges.js'

const STATUS = [
  'Name:\tbluetooth',
  'Uid:\t0\t0\t0\t0',
  'Gid:\t0\t0\t0\t0',
  'CapInh:\t0000000000000000',
  'CapPrm:\t0000000000003400',
  'CapEff:\t0000000000003400',
  'CapBnd:\t0000000000003400',
  '',
].join('\n')

await test('proc status parses uid, gid and effective capabilities', async () => {
  const identity = parse_proc_status(STATUS)
  assert.equal(identity.uid, 0)
  assert.equal(identity.gid, 0)
  assert.ok(has_capability(identity, 'CAP_NET_ADMIN'))
  assert.ok(has_capability(identity, 'CAP_NET_RAW'))
  assert.ok(has_capability(identity, 'CAP_NET_BIND_SERVICE'))
  assert.ok(!has_capability(identity, 'CAP_SYS_ADMIN'))
  assert.deepEqual(capabilities_of_mask('0x3400'), ['CAP_NET_BIND_SERVICE', 'CAP_NET_ADMIN', 'CAP_NET_RAW'])
  assert.deepEqual(effective_capabilities({ capabilities: ['CAP_NET_RAW'] }), ['CAP_NET_RAW'])
  const from_file = await current_identity({ readFile: async () => STATUS })
  assert.equal(from_file.uid, 0)
})

await test('validation rejects user, group and capabilities on session and user scopes', () => {
  for (const scope of ['session', 'user']) {
    const definition = { scope, user: 'root', group: 'root', groups: ['audio'], capabilities: ['CAP_NET_RAW'] }
    const checked = validate_privileges(definition)
    assert.equal(checked.ok, false)
    assert.deepEqual(checked.errors.map((item) => item.field).sort(), ['capabilities', 'group', 'groups', 'user'])
    const normalized = normalize({ name: 'demo', scope, exec: { binary: 'true' }, capabilities: ['CAP_NET_RAW'] })
    assert.equal(normalized.ok, false)
    assert.ok(normalized.errors.some((item) => item.field === 'capabilities'))
  }
  assert.equal(validate_privileges({ scope: 'system', user: 'root', capabilities: ['CAP_NET_RAW'] }).ok, true)
})

await test('setpriv argv matches the system service declaration', () => {
  const argv = build_setpriv_argv(BY_NAME.bluetooth, [
    '/opt/dominux/current/bin/dominux',
    'service',
    'exec',
    'bluetooth',
  ])
  assert.deepEqual(argv, [
    'setpriv',
    '--reuid=root',
    '--clear-groups',
    '--inh-caps=+net_admin,net_raw,net_bind_service',
    '--ambient-caps=+net_admin,net_raw,net_bind_service',
    '--bounding-set=+net_admin,net_raw,net_bind_service',
    '/opt/dominux/current/bin/dominux',
    'service',
    'exec',
    'bluetooth',
  ])
  const grouped = build_setpriv_argv({
    scope: 'system',
    user: 'dominux',
    group: 'dominux',
    groups: ['audio', 'video'],
    capabilities: [],
  }, ['/bin/true'])
  assert.deepEqual(grouped, ['setpriv', '--reuid=dominux', '--regid=dominux', '--groups=audio,video', '/bin/true'])
  const session = build_setpriv_argv({ scope: 'session', user: null, groups: [], capabilities: [] }, ['/bin/true'])
  assert.deepEqual(session, ['/bin/true'])
  const plain_system = build_setpriv_argv({ scope: 'system', user: null, group: null, groups: [], capabilities: [] }, [
    '/bin/true',
  ])
  assert.deepEqual(plain_system, ['/bin/true'])
})

await test('non-root system checks return needs-root with a hint and missing setpriv is permission-denied', async () => {
  const non_root = await check_system_privileges(BY_NAME.bluetooth, { identity: { uid: 1000 } })
  assert.equal(non_root.ok, false)
  assert.equal(non_root.code, 'needs-root')
  assert.ok(non_root.hint.includes('subsystem install --scope=system'))
  const missing = await check_system_privileges(BY_NAME.bluetooth, {
    identity: { uid: 0 },
    setpriv: null,
    has_setpriv: false,
  })
  assert.equal(missing.ok, false)
  assert.equal(missing.code, 'permission-denied')
  assert.ok(missing.hint.includes('setpriv'))
  const root = await check_system_privileges(BY_NAME.bluetooth, {
    identity: { uid: 0 },
    has_setpriv: true,
  })
  assert.equal(root.ok, true)
  assert.equal(root.setpriv, 'setpriv')
  const plain = await check_system_privileges({
    scope: 'system',
    user: null,
    group: null,
    groups: [],
    capabilities: [],
  }, {
    identity: { uid: 0 },
    has_setpriv: false,
  })
  assert.equal(plain.ok, true)
})

await test('prepare_system_spawn prefixes root spawns and rejects non-root system services', async () => {
  const prepared = await prepare_system_spawn(BY_NAME.bluetooth, ['/bin/dominux', 'service', 'exec', 'bluetooth'], {
    identity: { uid: 0 },
    setpriv: '/usr/bin/setpriv',
  })
  assert.equal(prepared.ok, true)
  assert.equal(prepared.argv[0], '/usr/bin/setpriv')
  assert.equal(prepared.argv.at(-1), 'bluetooth')
  const denied = await prepare_system_spawn(BY_NAME.bluetooth, ['/bin/dominux'], { identity: { uid: 1000 } })
  assert.equal(denied.ok, false)
  assert.equal(denied.code, 'needs-root')
  const session = await prepare_system_spawn({ scope: 'session' }, ['/bin/true'], { identity: { uid: 1000 } })
  assert.deepEqual(session, { ok: true, argv: ['/bin/true'], applied: false })
})

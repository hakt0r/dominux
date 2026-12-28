import { assert, test } from 'test:runner'
import { create_names, NAME_FLAGS, RELEASE_REPLY, REQUEST_REPLY } from '../src/dbusd/names.js'

const recorder = () => {
  const events = []
  return {
    events,
    signals: {
      owner_changed: (name, old_owner, new_owner) => events.push(['owner_changed', name, old_owner, new_owner]),
      acquired: (conn, name) => events.push(['acquired', conn.unique_name, name]),
      lost: (conn, name) => events.push(['lost', conn.unique_name, name]),
    },
  }
}

const make_peer = (names, id) => {
  const conn = { unique_name: null, owned_names: new Set(), id }
  names.bind_unique(conn)
  return conn
}

const setup = () => {
  const { events, signals } = recorder()
  const names = create_names({ signals })
  const a = make_peer(names, 'a')
  const b = make_peer(names, 'b')
  const c = make_peer(names, 'c')
  return { names, events, a, b, c }
}

await test('unique names are monotonic and never reused', () => {
  const { names, a, b, c } = setup()
  assert.equal(a.unique_name, ':1.1')
  assert.equal(b.unique_name, ':1.2')
  assert.equal(c.unique_name, ':1.3')
  assert.equal(names.bind_unique(a), ':1.1')
  assert.equal(names.owner_of(':1.1'), ':1.1')
  assert.equal(names.has_owner(':1.1'), true)
  assert.equal(names.resolve_connection(':1.1'), a)
  names.release_connection(a)
  assert.equal(names.owner_of(':1.1'), null)
  assert.equal(names.has_owner(':1.1'), false)
  const d = { unique_name: null, owned_names: new Set() }
  assert.equal(names.bind_unique(d), ':1.4')
  assert.equal(names.resolve_connection(':9.9'), null)
})

await test('RequestName ownership, AlreadyOwner and queue matrix', () => {
  const { names, events, a, b, c } = setup()
  assert.equal(names.request_name(a, 'org.example.Svc', 0), REQUEST_REPLY.PRIMARY_OWNER)
  assert.deepEqual(events, [
    ['owner_changed', 'org.example.Svc', '', ':1.1'],
    ['acquired', ':1.1', 'org.example.Svc'],
  ])
  assert.equal(a.owned_names.has('org.example.Svc'), true)
  events.length = 0
  assert.equal(names.request_name(a, 'org.example.Svc', NAME_FLAGS.ALLOW_REPLACEMENT), REQUEST_REPLY.ALREADY_OWNER)
  assert.deepEqual(events, [])
  assert.equal(names.request_name(b, 'org.example.Svc', NAME_FLAGS.DO_NOT_QUEUE), REQUEST_REPLY.EXISTS)
  assert.equal(names.request_name(c, 'org.example.Svc', NAME_FLAGS.DO_NOT_QUEUE), REQUEST_REPLY.EXISTS)
  assert.equal(names.request_name(b, 'org.example.Svc', 0), REQUEST_REPLY.IN_QUEUE)
  assert.equal(names.request_name(b, 'org.example.Svc', NAME_FLAGS.ALLOW_REPLACEMENT), REQUEST_REPLY.IN_QUEUE)
  assert.equal(names.request_name(c, 'org.example.Svc', 0), REQUEST_REPLY.IN_QUEUE)
  assert.deepEqual(events, [])
  assert.equal(names.owner_of('org.example.Svc'), ':1.1')
  assert.deepEqual(names.list_names(), ['org.freedesktop.DBus', ':1.1', ':1.2', ':1.3', 'org.example.Svc'])
})

await test('ReleaseName promotes the queue and emits ordered signals', () => {
  const { names, events, a, b, c } = setup()
  names.request_name(a, 'org.example.Svc', 0)
  names.request_name(b, 'org.example.Svc', 0)
  names.request_name(c, 'org.example.Svc', 0)
  events.length = 0
  assert.equal(names.release_name(a, 'org.example.Svc'), RELEASE_REPLY.RELEASED)
  assert.deepEqual(events, [
    ['lost', ':1.1', 'org.example.Svc'],
    ['owner_changed', 'org.example.Svc', ':1.1', ':1.2'],
    ['acquired', ':1.2', 'org.example.Svc'],
  ])
  assert.equal(names.owner_of('org.example.Svc'), ':1.2')
  assert.equal(names.resolve_connection('org.example.Svc'), b)
  events.length = 0
  assert.equal(names.release_name(c, 'org.example.Svc'), RELEASE_REPLY.NOT_OWNER)
  assert.deepEqual(events, [])
  assert.equal(names.release_name(b, 'org.example.Svc'), RELEASE_REPLY.RELEASED)
  assert.deepEqual(events, [
    ['lost', ':1.2', 'org.example.Svc'],
    ['owner_changed', 'org.example.Svc', ':1.2', ''],
  ])
  assert.equal(names.owner_of('org.example.Svc'), null)
  assert.equal(names.release_name(b, 'org.example.Svc'), RELEASE_REPLY.NON_EXISTENT)
  assert.equal(names.release_name(a, 'org.example.Other'), RELEASE_REPLY.NON_EXISTENT)
})

await test('ReleaseName removes a queued owner without changing the primary', () => {
  const { names, events, a, b } = setup()
  names.request_name(a, 'org.example.Svc', 0)
  names.request_name(b, 'org.example.Svc', 0)
  events.length = 0
  assert.equal(names.release_name(b, 'org.example.Svc'), RELEASE_REPLY.NOT_OWNER)
  assert.deepEqual(events, [])
  names.release_name(a, 'org.example.Svc')
  assert.equal(names.owner_of('org.example.Svc'), null)
})

await test('ALLOW_REPLACEMENT and REPLACE_EXISTING transfer ownership and keep old owner queued', () => {
  const { names, events, a, b, c } = setup()
  names.request_name(a, 'org.example.Svc', NAME_FLAGS.ALLOW_REPLACEMENT)
  events.length = 0
  assert.equal(names.request_name(b, 'org.example.Svc', NAME_FLAGS.REPLACE_EXISTING), REQUEST_REPLY.PRIMARY_OWNER)
  assert.deepEqual(events, [
    ['lost', ':1.1', 'org.example.Svc'],
    ['owner_changed', 'org.example.Svc', ':1.1', ':1.2'],
    ['acquired', ':1.2', 'org.example.Svc'],
  ])
  assert.equal(names.owner_of('org.example.Svc'), ':1.2')
  assert.equal(a.owned_names.has('org.example.Svc'), false)
  assert.equal(b.owned_names.has('org.example.Svc'), true)
  events.length = 0
  assert.equal(
    names.request_name(c, 'org.example.Svc', NAME_FLAGS.REPLACE_EXISTING | NAME_FLAGS.DO_NOT_QUEUE),
    REQUEST_REPLY.EXISTS,
  )
  assert.deepEqual(events, [])
  assert.equal(names.request_name(c, 'org.example.Svc', NAME_FLAGS.REPLACE_EXISTING), REQUEST_REPLY.IN_QUEUE)
  events.length = 0
  assert.equal(names.release_name(b, 'org.example.Svc'), RELEASE_REPLY.RELEASED)
  assert.equal(names.owner_of('org.example.Svc'), ':1.1')
  assert.deepEqual(events, [
    ['lost', ':1.2', 'org.example.Svc'],
    ['owner_changed', 'org.example.Svc', ':1.2', ':1.1'],
    ['acquired', ':1.1', 'org.example.Svc'],
  ])
})

await test('replacement refused when the owner does not allow it, and queue order is preserved', () => {
  const { names, events, a, b, c } = setup()
  names.request_name(a, 'org.example.Svc', 0)
  events.length = 0
  assert.equal(names.request_name(b, 'org.example.Svc', NAME_FLAGS.REPLACE_EXISTING), REQUEST_REPLY.IN_QUEUE)
  assert.deepEqual(events, [])
  assert.equal(names.request_name(c, 'org.example.Svc', 0), REQUEST_REPLY.IN_QUEUE)
  names.release_name(a, 'org.example.Svc')
  assert.equal(names.owner_of('org.example.Svc'), ':1.2')
  assert.equal(c.owned_names.has('org.example.Svc'), false)
})

await test('disconnect cleanup releases owned names, promotes queues and retires the unique name', () => {
  const { names, events, a, b, c } = setup()
  names.request_name(a, 'org.example.Foo', 0)
  names.request_name(b, 'org.example.Foo', 0)
  names.request_name(c, 'org.example.Bar', 0)
  names.request_name(a, 'org.example.Baz', 0)
  names.request_name(c, 'org.example.Baz', 0)
  events.length = 0
  names.release_connection(a)
  assert.equal(names.owner_of('org.example.Foo'), ':1.2')
  assert.equal(names.owner_of('org.example.Baz'), ':1.3')
  assert.equal(names.owner_of(':1.1'), null)
  assert.deepEqual(events, [
    ['lost', ':1.1', 'org.example.Foo'],
    ['owner_changed', 'org.example.Foo', ':1.1', ':1.2'],
    ['acquired', ':1.2', 'org.example.Foo'],
    ['lost', ':1.1', 'org.example.Baz'],
    ['owner_changed', 'org.example.Baz', ':1.1', ':1.3'],
    ['acquired', ':1.3', 'org.example.Baz'],
    ['lost', ':1.1', ':1.1'],
    ['owner_changed', ':1.1', ':1.1', ''],
  ])
  events.length = 0
  names.release_connection(a)
  assert.deepEqual(events, [])
  assert.equal(names.release_name(b, 'org.example.Foo'), RELEASE_REPLY.RELEASED)
  assert.equal(names.owner_of('org.example.Bar'), ':1.3')
})

await test('disconnect drops queued entries without disturbing other owners', () => {
  const { names, events, a, b } = setup()
  names.request_name(a, 'org.example.Svc', 0)
  names.request_name(b, 'org.example.Svc', 0)
  events.length = 0
  names.release_connection(b)
  assert.equal(names.owner_of('org.example.Svc'), ':1.1')
  assert.deepEqual(events, [['lost', ':1.2', ':1.2'], ['owner_changed', ':1.2', ':1.2', '']])
  names.release_name(a, 'org.example.Svc')
  assert.equal(names.owner_of('org.example.Svc'), null)
})

await test('queued owners update flags, replacement requires the current owner grant, and queued owners list in order', () => {
  const { names, events, a, b, c } = setup()
  names.request_name(a, 'org.example.Svc', 0)
  names.request_name(b, 'org.example.Svc', NAME_FLAGS.REPLACE_EXISTING)
  assert.equal(names.request_name(a, 'org.example.Svc', NAME_FLAGS.ALLOW_REPLACEMENT), REQUEST_REPLY.ALREADY_OWNER)
  events.length = 0
  assert.equal(names.request_name(b, 'org.example.Svc', NAME_FLAGS.REPLACE_EXISTING), REQUEST_REPLY.PRIMARY_OWNER)
  assert.equal(names.owner_of('org.example.Svc'), ':1.2')
  assert.deepEqual(events.map((entry) => entry[0]), ['lost', 'owner_changed', 'acquired'])
  assert.equal(names.request_name(c, 'org.example.Svc', 0), REQUEST_REPLY.IN_QUEUE)
  assert.deepEqual(names.list_queued_owners('org.example.Svc'), [':1.2', ':1.1', ':1.3'])
  assert.equal(names.list_queued_owners('org.example.None'), null)
})

await test('the bus driver name is always reported as owned and listed first', () => {
  const { names, a } = setup()
  assert.equal(names.has_owner('org.freedesktop.DBus'), true)
  assert.equal(names.owner_of('org.freedesktop.DBus'), 'org.freedesktop.DBus')
  assert.equal(names.resolve_connection('org.freedesktop.DBus'), null)
  assert.equal(names.list_names()[0], 'org.freedesktop.DBus')
  assert.equal(names.has_owner('org.example.None'), false)
  assert.equal(names.has_owner(':1.9'), false)
  assert.equal(names.owner_of(a.unique_name), ':1.1')
})

import { assert, test } from 'test:runner'
import { normalize } from '../src/service/definition.js'
import { build_plan } from '../src/service/plan.js'

const def = (name, extra = {}) => {
  const result = normalize({ name, scope: 'session', exec: { binary: 'true' }, ready: 'immediate', ...extra })
  assert.equal(result.ok, true, `${name}: ${JSON.stringify(result.errors)}`)
  return result.definition
}

await test('plan orders requires, wants, after and before edges and keeps catalog tie order', () => {
  const units = [
    def('zeta'),
    def('alpha'),
    def('dependent', { after: ['zeta'], requires: ['alpha'], wants: ['beta'] }),
    def('beta'),
    def('early', { before: ['zeta'] }),
  ]
  const plan = build_plan(units)
  assert.equal(plan.ok, true, JSON.stringify(plan.errors))
  assert.deepEqual(plan.units.dependent.deps, { requires: ['alpha'], wants: ['beta'], after: ['zeta'], before: [] })
  assert.ok(plan.order.indexOf('early') < plan.order.indexOf('zeta'))
  assert.ok(plan.order.indexOf('zeta') < plan.order.indexOf('dependent'))
  assert.ok(plan.order.indexOf('alpha') < plan.order.indexOf('dependent'))
  assert.ok(plan.order.indexOf('beta') < plan.order.indexOf('dependent'))
  assert.deepEqual(plan.order.slice(0, 2), ['alpha', 'beta'])
})

await test('socket units precede their service in the plan items', () => {
  const plan = build_plan([
    def('dbus', { sockets: [{ name: 'bus', path: 'bus' }] }),
    def('notify', { after: ['dbus'] }),
  ])
  assert.equal(plan.ok, true)
  assert.deepEqual(plan.items.map((item) => `${item.kind}:${item.name}`), [
    'socket:dbus.socket',
    'service:dbus',
    'service:notify',
  ])
  assert.deepEqual(plan.order, ['dbus', 'notify'])
})

await test('provider tags resolve dependencies by provides', () => {
  const plan = build_plan([
    def('bus', { provides: ['dbus'] }),
    def('audio', { wants: ['dbus'], after: ['dbus'] }),
  ])
  assert.equal(plan.ok, true)
  assert.deepEqual(plan.units.audio.deps.wants, ['bus'])
  assert.deepEqual(plan.units.audio.deps.after, ['bus'])
  assert.ok(plan.order.indexOf('bus') < plan.order.indexOf('audio'))
})

await test('dependency cycles are plan error values with the cycle path', () => {
  const plan = build_plan([
    def('a', { after: ['b'] }),
    def('b', { after: ['c'] }),
    def('c', { after: ['a'] }),
  ])
  assert.equal(plan.ok, false)
  assert.equal(plan.errors[0].code, 'cycle')
  const cycle = plan.errors[0].cycle
  assert.equal(cycle[0], cycle.at(-1))
  assert.deepEqual([...new Set(cycle)].sort(), ['a', 'b', 'c'])
  assert.ok(plan.errors[0].message.includes(' -> '))
})

await test('unknown dependencies are error values', () => {
  const plan = build_plan([def('a', { requires: ['ghost'] })])
  assert.equal(plan.ok, false)
  assert.equal(plan.errors[0].code, 'unknown-dependency')
  assert.ok(plan.errors[0].message.includes('ghost'))
  const after = build_plan([def('a', { after: ['ghost'] })])
  assert.equal(after.ok, false)
})

await test('requires on a known but inactive service fails; wants and after are ignored', () => {
  const server = def('server', { kind: 'session' })
  const dbus = def('dbus')
  const wm = def('wm', { kind: 'session', requires: ['server'], after: ['dbus'] })
  const allowed = build_plan([server, wm], { known: [server, dbus, wm] })
  assert.equal(allowed.ok, true, JSON.stringify(allowed.errors))
  assert.deepEqual(allowed.units.wm.deps.after, [])
  const refused = build_plan([wm], { known: [server, dbus, wm] })
  assert.equal(refused.ok, false)
  assert.equal(refused.errors[0].code, 'dependency-disabled')
})

await test('cross-scope ordering edges are dropped and conflicts report errors', () => {
  const session_dbus = def('dbus')
  const mesh = normalize({
    name: 'mesh',
    scope: 'user',
    exec: { binary: 'true' },
    wants: ['dbus'],
    after: ['dbus'],
    ready: 'immediate',
  }).definition
  const plan = build_plan([session_dbus, mesh])
  assert.equal(plan.ok, true, JSON.stringify(plan.errors))
  assert.deepEqual(plan.units.mesh.deps.after, [])
  const conflict = build_plan([def('a', { conflicts: ['b'] }), def('b')])
  assert.equal(conflict.ok, false)
  assert.equal(conflict.errors[0].code, 'conflict')
})

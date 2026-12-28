// session-teardown — the session plan bounds bar/launcher stop time so a
// lingering teardown timer cannot hold the wrapper open.

import { assert, test } from 'test:runner'
import { remove } from 'rt:io'
import { normalize } from '../src/service/definition.js'
import { build_plan } from '../src/service/plan.js'
import { create_supervisor, result_code } from '../src/service/supervisor.js'
import { PROMPT_STOP_SEC, prompt_stops } from '../tools/session/supervisor.js'

const the_error = (error) => error

const definition = (name, extra = {}) => {
  const result = normalize({
    name,
    scope: 'session',
    kind: 'daemon',
    ready: 'immediate',
    exec: { binary: '/bin/true', args: [] },
    ...extra,
  })
  assert.equal(result.ok, true, JSON.stringify(result.errors))
  return result.definition
}

const plan_for = (units) => {
  const definitions = units.map((unit) => unit.definition)
  const plan = build_plan(units, { known: definitions })
  assert.equal(plan.ok, true, JSON.stringify(plan.errors))
  return plan
}

await test('prompt_stops bounds only the bar and launcher units', () => {
  const defs = {
    server: definition('server', { kind: 'session' }),
    bar: definition('bar'),
    launcher: definition('launcher'),
    wm: definition('wm', { kind: 'session' }),
  }
  const plan = plan_for(Object.entries(defs).map(([name, def]) => ({ name, definition: def, argv: ['/bin/true'] })))
  const bounded = prompt_stops(plan)
  assert.equal(bounded.units.bar.definition.stopTimeoutSec, PROMPT_STOP_SEC)
  assert.equal(bounded.units.launcher.definition.stopTimeoutSec, PROMPT_STOP_SEC)
  assert.equal(bounded.units.server.definition.stopTimeoutSec, defs.server.stopTimeoutSec)
  assert.equal(bounded.units.wm.definition.stopTimeoutSec, defs.wm.stopTimeoutSec)
  assert.equal(plan.units.bar.definition.stopTimeoutSec, 5, 'the original plan is left untouched')
})

await test('a bar-like process that ignores SIGTERM is killed within the prompt window', async () => {
  const base = `/tmp/dominux-teardown-${Date.now()}-${Math.floor(Math.random() * 1000)}`
  const roots = { scope: 'session', runtime: `${base}/run`, state: `${base}/state`, log: `${base}/log` }
  try {
    const server = definition('server', { kind: 'session' })
    const bar = definition('bar')
    const plan = plan_for([
      { name: 'server', definition: server, argv: ['/bin/sh', '-c', 'sleep 0.2'] },
      { name: 'bar', definition: bar, argv: ['/bin/sh', '-c', 'trap "" TERM; sleep 2'] },
    ])
    const bounded = prompt_stops(plan)
    const started = Date.now()
    const supervisor = create_supervisor(bounded, { roots, session_id: 'test', sweep: false })
    const result = await supervisor.run()
    const elapsed = Date.now() - started
    assert.equal(result_code(result, false), 0)
    assert.ok(elapsed < PROMPT_STOP_SEC * 1000 + 900, `teardown stayed prompt (${elapsed}ms)`)
    assert.equal(supervisor.records().bar.exitSignal, 'SIGKILL', 'the lingering daemon is escalated')
  } finally {
    await remove(base, { recursive: true }).catch(the_error)
  }
})

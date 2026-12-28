import { assert, test } from 'test:runner'
import { readFile, remove, stat } from 'rt:io'
import { execPath } from 'rt:process'
import { normalize } from '../src/service/definition.js'
import { build_plan } from '../src/service/plan.js'
import { create_supervisor } from '../src/service/supervisor.js'

const FIXTURES = new URL('./fixtures/service/', import.meta.url).pathname
const ECHO = `${FIXTURES}echo.js`
const FLAKY = `${FIXTURES}flaky.js`

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const until_async = async (predicate, timeout_ms = 6000) => {
  const deadline = Date.now() + timeout_ms
  while (Date.now() < deadline) {
    if (await predicate()) return true
    await sleep(40)
  }
  return await predicate()
}

const def = (name, extra) => {
  const result = normalize({ name, scope: 'session', kind: 'daemon', ready: 'immediate', ...extra })
  assert.equal(result.ok, true, JSON.stringify(result.errors))
  return result.definition
}

const plan_for = (units) => {
  const definitions = units.map((unit) => unit.definition)
  const plan = build_plan(units, { known: definitions })
  assert.equal(plan.ok, true, JSON.stringify(plan.errors))
  return plan
}

await test('real fixture daemons restart, log per service, write services.json and teardown cleanly', async () => {
  const root = `/tmp/dominux-integration-${Date.now()}-${Math.floor(Math.random() * 1000)}`
  const roots = {
    scope: 'session',
    session_id: 'integ',
    runtime: `${root}/run`,
    state: `${root}/state`,
    log: `${root}/log`,
  }
  const echo = def('echo', { exec: { binary: '/bin/true', args: [] }, restart: 'on-failure' })
  const flaky = def('flaky', {
    exec: { binary: '/bin/true', args: [] },
    restart: 'on-failure',
    backoff: { initialMs: 40, factor: 1, maxMs: 40 },
    startLimit: { count: 5, intervalSec: 10 },
    env: { FLAKY_COUNTER: '{state}/count' },
  })
  const units = [
    { name: 'echo', definition: echo, argv: [execPath(), 'run', ECHO] },
    { name: 'flaky', definition: flaky, argv: [execPath(), 'run', FLAKY] },
  ]
  const plan = plan_for(units)
  const supervisor = create_supervisor(plan, { roots, session_id: 'integ', base_env: {}, sweep: false })
  try {
    await supervisor.start()
    const restarted = await until_async(() => {
      const record = supervisor.records().flaky
      return record.active === 'active' && record.restarts >= 1
    })
    assert.equal(restarted, true, JSON.stringify(supervisor.records()))
    const state_path = `${roots.runtime}/services.json`
    const doc = await readFile(state_path, { encoding: 'utf8' }).then((text) => JSON.parse(text))
    assert.equal(doc.version, 1)
    assert.equal(doc.session, 'integ')
    assert.equal(doc.units.flaky.restarts, 1)
    assert.equal(doc.units.echo.active, 'active')
    const info = await stat(state_path)
    assert.equal(info.mode & 0o777, 0o600)
    const logged = await until_async(async () => {
      const flaky_log = await readFile(`${roots.log}/flaky.log`, { encoding: 'utf8' }).catch(() => '')
      const echo_log = await readFile(`${roots.log}/echo.log`, { encoding: 'utf8' }).catch(() => '')
      return flaky_log.includes('fixture-first-run') && flaky_log.includes('fixture-stable') &&
        echo_log.includes('fixture-ready')
    }, 3000)
    assert.equal(logged, true)

    await supervisor.stop()
    const stopped = await until_async(async () => {
      const text = await readFile(`${roots.log}/echo.log`, { encoding: 'utf8' }).catch(() => null)
      return typeof text === 'string' && text.includes('fixture-stopped')
    }, 2000)
    assert.equal(stopped, true)
    const final_doc = await readFile(state_path, { encoding: 'utf8' }).then((text) => JSON.parse(text))
    assert.equal(final_doc.units.echo.active, 'inactive')
    assert.equal(final_doc.units.echo.exitCode, 0)
    assert.equal(final_doc.units.flaky.active, 'inactive')
  } finally {
    await remove(root, { recursive: true })
  }
})

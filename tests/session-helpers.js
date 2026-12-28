// session — unit tests for the env table, profiles, components, the plan and
// the generated i3/wallpaper assets.

import { assert } from 'test:runner'
import { normalize } from '../src/service/definition.js'
import { build_plan } from '../src/service/plan.js'

const keys = (rows) => rows.map((row) => row.key)
const context = (overrides = {}) => ({
  binaries: new Set(),
  bundle: {},
  sockets: new Set(),
  env: {},
  nested: false,
  ...overrides,
})

const supervisor_plan = (definitions, argv) => {
  const units = definitions.map((raw, index) => {
    const normalized = normalize(raw)
    assert.equal(normalized.ok, true)
    return { name: normalized.definition.name, definition: normalized.definition, argv: argv[index] }
  })
  const plan = build_plan(units, { known: definitions })
  assert.equal(plan.ok, true)
  return plan
}

const supervisor_roots = (label) => {
  const base = `/tmp/dominux-${label}-${Date.now()}-${Math.floor(Math.random() * 1000)}`
  return { base, roots: { scope: 'session', runtime: `${base}/run`, state: `${base}/state`, log: `${base}/log` } }
}

const flaky_stream = () => {
  let attempts = 0
  return {
    attempts: () => attempts,
    lines: async function* () {
      attempts += 1
      if (attempts === 1) throw new Error('rt:process: operation timed out')
      yield 'still here'
    },
  }
}

export { context, flaky_stream, keys, supervisor_plan, supervisor_roots }

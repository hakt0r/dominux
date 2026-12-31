// inspect --profile — inspector endpoint parsing, profile aggregation and formatting.

import { assert, test } from 'test:runner'
import { parse_endpoint, profile_text, run_profile, summarize_profile } from '../src/inspect/profile.js'

const frame = (functionName, url, lineNumber) => ({ callFrame: { functionName, url, lineNumber } })

await test('parse_endpoint accepts host:port, a bare port and rejects junk', () => {
  assert.deepEqual(parse_endpoint(''), { host: '127.0.0.1', port: 9229 })
  assert.deepEqual(parse_endpoint('9229'), { host: '127.0.0.1', port: 9229 })
  assert.deepEqual(parse_endpoint('localhost:9333'), { host: 'localhost', port: 9333 })
  assert.ok(parse_endpoint('nope:x') instanceof Error)
})

await test('summarize_profile aggregates self time per function and reports percentages', () => {
  const profile = {
    nodes: [
      { id: 1, ...frame('compose', 'file:///src/compositor.js', 99) },
      { id: 2, ...frame('', 'file:///src/x.js', 4) },
      { id: 3, ...frame('compose', 'file:///src/compositor.js', 99) },
    ],
    samples: [1, 1, 2, 3],
    timeDeltas: [1000, 3000, 2000, 4000],
  }
  const summary = summarize_profile(profile)
  assert.equal(summary.samples, 4)
  assert.equal(summary.totalMs, 10)
  assert.equal(summary.rows.length, 2)
  assert.equal(summary.rows[0].name, 'compose')
  assert.equal(summary.rows[0].url, 'file:///src/compositor.js')
  assert.equal(summary.rows[0].line, 100)
  assert.equal(summary.rows[0].selfMs, 8)
  assert.equal(summary.rows[0].pct, 80)
  assert.equal(summary.rows[1].name, '(anonymous)')
  assert.equal(summary.rows[1].pct, 20)
  const text = profile_text(summary, { endpoint: '127.0.0.1:9229', ms: 3000 })
  assert.ok(text.includes('profile 3000ms  127.0.0.1:9229  total 10 ms  samples 4'))
  assert.ok(text.includes('80.0%'))
  assert.ok(text.includes('compose file:///src/compositor.js:100'))
})

await test('run_profile turns a bad endpoint into an error value', async () => {
  const result = await run_profile({ profile: 100, port: 'bad:x' })
  assert.ok(result instanceof Error)
  assert.ok(result.message.includes('inspector endpoint'))
})

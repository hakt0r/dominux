// config — transports and the input-device filter.

import { test, assert } from 'test:runner'
import { merge_config } from '../src/config.js'

await test('the default listens on unix only', () => {
  assert.deepEqual(merge_config({}, [':5']).listen, ['unix'])
})

await test('-listen adds a transport and -nolisten removes one', () => {
  assert.deepEqual(merge_config({}, ['-listen', 'tcp']).listen, ['unix', 'tcp'])
  assert.deepEqual(merge_config({}, ['-nolisten', 'unix', '-listen', 'tcp']).listen, ['tcp'])
  assert.deepEqual(merge_config({}, ['-listen', 'all']).listen, ['unix', 'tcp'])
})

await test('a file transport list replaces the default', () => {
  assert.deepEqual(merge_config({ listen: ['tcp'] }, []).listen, ['tcp'])
})

await test('an unknown transport is rejected', () => {
  let thrown = null
  try {
    merge_config({}, ['-listen', 'udp'])
  } catch (error) {
    thrown = error
  }
  assert.ok(thrown instanceof Error, 'unknown transports throw')
})

await test('-port and -input survive the merge', () => {
  const merged = merge_config({}, ['-port', '6010', '-input', 'event3, event5'])
  assert.equal(merged.tcpPort, 6010)
  assert.deepEqual(merged.input, ['event3', 'event5'])
})

await test('bare -nolisten selects no transport', () => {
  assert.deepEqual(merge_config({}, ['-nolisten']).listen, [])
})

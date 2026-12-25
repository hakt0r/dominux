// log — the level filter, the injectable Sink and the -logfile path.

import { test, assert } from 'test:runner'
import { readFile, remove } from 'rt:io'
import { create_log, file_sink, open_log } from '../src/log.js'

const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

await test('create_log filters below the level and renders the extra fields', () => {
  const lines = []
  const log = create_log('info', (line) => lines.push(line))
  log.debug('loop', 'hidden')
  log.info('loop', 'hello', { n: 1 })
  log.error('os', 'boom')
  assert.equal(lines.length, 2, 'debug is filtered out')
  assert.ok(lines[0].includes('INFO loop: hello {"n":1}'), 'info line carries the JSON extra')
  assert.ok(lines[1].endsWith('ERROR os: boom'), 'error line is rendered')
})

await test('file_sink writes one line per record in order', async () => {
  const calls = []
  const sink = file_sink('/tmp/dominux-log-test', (path, text) => {
    calls.push([path, text])
    return Promise.resolve()
  })
  const log = create_log('debug', sink)
  log.info('server', 'one')
  log.warn('server', 'two')
  await settle()
  assert.equal(calls.length, 2)
  assert.equal(calls[0][0], '/tmp/dominux-log-test', 'the path is passed through')
  assert.ok(calls[0][1].includes('INFO server: one\n'), 'first line')
  assert.ok(calls[1][1].includes('WARN server: two\n'), 'second line')
})

await test('open_log with a path creates and appends to the log file', async () => {
  const path = `/tmp/dominux-log-${Date.now()}.log`
  const log = open_log('info', path)
  log.info('dominux', 'file-sink-check')
  await settle()
  const text = await readFile(path, { encoding: 'utf8' })
  assert.ok(text.includes('INFO dominux: file-sink-check'), 'the log line reaches the file')
  await remove(path)
})

await test('open_log without a path keeps the default stderr behaviour', () => {
  const log = open_log('info', null)
  assert.equal(log.level, 'info')
  const filtered = open_log('warn', '')
  assert.equal(filtered.level, 'warn')
})

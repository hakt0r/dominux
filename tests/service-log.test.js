import { assert, test } from 'test:runner'
import { mkdir, readFile, remove, writeFile } from 'rt:io'
import { format_line, LOG_LIMIT, pump, rotate_if_large, tail, write_line } from '../src/service/log.js'

const temp_dir = (label) => `/tmp/dominux-log-${label}-${Date.now()}-${Math.floor(Math.random() * 1000)}`

await test('line format is text by default and JSON when DOMINUX_LOG_JSON is set', () => {
  const text = format_line('info', 'dbus', 'started', { pid: 42 }, { now: Date.UTC(2026, 0, 1) })
  assert.equal(text, '2026-01-01T00:00:00.000Z INFO dbus: started {"pid":42}')
  const plain = format_line('warn', 'audio', 'fallback', undefined, { now: Date.UTC(2026, 0, 1) })
  assert.equal(plain, '2026-01-01T00:00:00.000Z WARN audio: fallback')
  const json = format_line('error', 'notify', 'boom', { code: 1 }, { now: Date.UTC(2026, 0, 1), json: true })
  assert.deepEqual(JSON.parse(json), {
    ts: '2026-01-01T00:00:00.000Z',
    level: 'error',
    service: 'notify',
    msg: 'boom',
    fields: { code: 1 },
  })
})

await test('service logs rotate at one MiB and keep one archive', async () => {
  assert.equal(LOG_LIMIT, 1024 * 1024)
  const root = temp_dir('rotate')
  try {
    await mkdir(root)
    const path = `${root}/dbus.log`
    await writeFile(path, 'x'.repeat(32))
    assert.equal(await rotate_if_large(path, 16), null)
    const archived = await readFile(`${path}.1`, { encoding: 'utf8' })
    assert.equal(archived.length, 32)
    assert.equal(await readFile(path, { encoding: 'utf8' }), '')
    await writeFile(path, 'y'.repeat(20))
    await rotate_if_large(path, 16)
    assert.equal((await readFile(`${path}.1`, { encoding: 'utf8' })).length, 20)
    await writeFile(path, 'small')
    assert.equal(await rotate_if_large(path, 16), null)
    assert.equal(await readFile(path, { encoding: 'utf8' }), 'small')
  } finally {
    await remove(root, { recursive: true })
  }
})

await test('write_line and tail work per service file', async () => {
  const root = temp_dir('tail')
  try {
    await mkdir(root)
    const path = `${root}/audio.log`
    await write_line(path, 'info', 'audio', 'one', undefined, { now: 0 })
    await write_line(path, 'info', 'audio', 'two', { n: 2 }, { now: 0 })
    await write_line(path, 'error', 'audio', 'three', undefined, { now: 0 })
    const last = await tail(path, 2)
    assert.equal(last.split('\n').length, 2)
    assert.ok(last.includes('audio: two'))
    assert.ok(last.includes('audio: three'))
    assert.equal(await tail(`${root}/missing.log`, 2), null)
  } finally {
    await remove(root, { recursive: true })
  }
})

await test('the pump retries a timed-out read instead of treating it as EOF', async () => {
  const root = temp_dir('pump')
  try {
    await mkdir(root)
    const path = `${root}/pump.log`
    let attempts = 0
    const stream = {
      lines: async function* () {
        attempts += 1
        if (attempts === 1) throw new Error('timed out')
        yield 'still here'
      },
    }
    await pump(stream, path)
    assert.equal(await readFile(path, { encoding: 'utf8' }), 'still here\n')
    assert.equal(attempts, 2)
    assert.equal(await pump(null, path), null)
  } finally {
    await remove(root, { recursive: true })
  }
})

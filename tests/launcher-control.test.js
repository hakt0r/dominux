// launcher control — the one-line file channel: the client writes a stamped
// request, the daemon answers only a fresh change, and a stale heartbeat means
// no daemon instead of a wait.

import { assert, test } from 'test:runner'
import { open_control, send_command } from '../src/launcher/control.js'

const PATH = '/run/user/1/dominux/launcher-X1'
const BEAT = `${PATH}.beat`
const TEMP = `${PATH}.tmp`

const fake_io = (files = {}) => {
  const store = new Map(Object.entries(files))
  const calls = { written: [], removed: [] }
  return {
    store,
    calls,
    io: {
      read: async (path) => {
        if (!store.has(path)) throw new Error('enoent')
        return store.get(path)
      },
      write: async (path, text) => {
        store.set(path, text)
        calls.written.push(path)
        return true
      },
      remove: async (path) => {
        store.delete(path)
        calls.removed.push(path)
        return true
      },
      move: async (from, to) => {
        store.set(to, store.get(from))
        store.delete(from)
        return true
      },
      make: async () => true,
    },
  }
}

const NOW = 1_000_000

test('a client with a fresh heartbeat writes a stamped request and renames it into place', async () => {
  const fake = fake_io({ [BEAT]: `${NOW - 100}\n` })
  const ok = await send_command(PATH, 'toggle', { ...fake.io, now: () => NOW })
  assert.equal(ok, true)
  assert.deepEqual(fake.calls.written, [TEMP])
  assert.equal(fake.store.get(PATH), `${NOW} toggle\n`)
  assert.equal(fake.store.has(TEMP), false)
})

test('a missing or stale heartbeat means no daemon, and nothing is written', async () => {
  const missing = fake_io({})
  assert.equal(await send_command(PATH, 'toggle', { ...missing.io, now: () => NOW }), false)
  const stale = fake_io({ [BEAT]: `${NOW - 60_000}\n` })
  assert.equal(await send_command(PATH, 'toggle', { ...stale.io, now: () => NOW }), false)
  assert.deepEqual(stale.calls.written, [])
})

test('a failed write or rename reports false instead of throwing', async () => {
  const fake = fake_io({ [BEAT]: `${NOW}\n` })
  const denied = {
    ...fake.io,
    write: async () => {
      throw new Error('denied')
    },
    now: () => NOW,
  }
  assert.equal(await send_command(PATH, 'toggle', denied), false)
  const stuck = {
    ...fake.io,
    move: async () => {
      throw new Error('exdev')
    },
    now: () => NOW,
  }
  assert.equal(await send_command(PATH, 'toggle', stuck), false)
})

test('the daemon seeds with whatever request already exists, so a stale one is ignored', async () => {
  const fake = fake_io({ [PATH]: '1 toggle\n' })
  const control = await open_control(PATH, fake.io)
  assert.equal(await control.read(), null)
})

test('the daemon answers a changed request once and returns only the verb', async () => {
  const fake = fake_io({})
  const control = await open_control(PATH, fake.io)
  assert.equal(await control.read(), null)
  fake.store.set(PATH, '2 toggle\n')
  assert.equal(await control.read(), 'toggle')
  assert.equal(await control.read(), null)
  fake.store.set(PATH, '3 hide\n')
  assert.equal(await control.read(), 'hide')
})

test('reindex travels through the same one-line channel as toggle', async () => {
  const fake = fake_io({ [BEAT]: `${NOW - 10}\n` })
  const control = await open_control(PATH, fake.io)
  assert.equal(await send_command(PATH, 'reindex', { ...fake.io, now: () => NOW }), true)
  assert.equal(fake.store.get(PATH), `${NOW} reindex\n`)
  assert.equal(await control.read(), 'reindex')
})

test('the daemon beats on its own clock, not on every poll', async () => {
  let clock = NOW
  const fake = fake_io({})
  const control = await open_control(PATH, { ...fake.io, now: () => clock })
  await control.read()
  assert.equal(fake.store.get(BEAT), `${NOW}\n`)
  await control.read()
  assert.equal(fake.calls.written.filter((path) => path === BEAT).length, 1)
  clock += 5000
  await control.read()
  assert.equal(fake.store.get(BEAT), `${NOW + 5000}\n`)
})

test('closing removes the request, the heartbeat and any half-written file', async () => {
  const fake = fake_io({})
  const control = await open_control(PATH, fake.io)
  await control.close()
  assert.deepEqual(fake.calls.removed.sort(), [BEAT, PATH, TEMP].sort())
})

test('waiting on the control channel wakes on a file change and disposes the watch', async () => {
  const fake = fake_io({})
  const listeners = new Set()
  let disposed = 0
  const watch = () => ({
    subscribe(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    dispose() {
      disposed += 1
    },
  })
  const control = await open_control(PATH, { ...fake.io, watch })
  const pending = control.wait(5000)
  await Promise.resolve()
  assert.equal(listeners.size, 1, 'the watch is armed once on the first wait')
  fake.store.set(PATH, '2 toggle\n')
  for (const fn of [...listeners]) fn()
  assert.equal(await pending, true, 'a change resolves the wait immediately')
  assert.equal(await control.read(), 'toggle')
  const idle = await control.wait(1)
  assert.equal(idle, false, 'a quiet channel times out without spinning')
  await control.close()
  assert.equal(disposed, 1, 'closing disposes the native file watch')
  assert.equal(listeners.size, 0)
})

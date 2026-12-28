import { assert, test } from 'test:runner'
import { mkdir, remove } from 'rt:io'
import {
  clear_session_lock,
  list_session_locks,
  read_session_lock,
  session_lock_path,
  write_session_lock,
} from '../src/seat/session-lock.js'
import { session_runtime, session_socket } from '../tools/session/runtime.js'
import { seat_descriptor } from '../tools/dm/seat.js'
import { session_environment } from '../tools/dm/greeter.js'
import { merge_pam_env, pam_env } from '../tools/session/pam.js'

let counter = 0
const roots = []

const temp_root = async () => {
  const root = `/tmp/dominux-session-seat-${Date.now()}-${counter++}`
  await mkdir(root)
  roots.push(root)
  return root
}

const cleanup = async () => {
  for (const root of roots.splice(0)) await remove(root, { recursive: true }).catch(() => {})
}

await test('two seats of the same user get distinct runtime and socket paths', () => {
  const seat0 = session_runtime('/state/runtime', 'dominux', 1, 'seat0')
  const seat1 = session_runtime('/state/runtime', 'dominux', 2, 'seat1')
  assert.equal(seat0, '/state/runtime/dominux-seat0-1')
  assert.equal(seat1, '/state/runtime/dominux-seat1-2')
  assert.notEqual(seat0, seat1)
  assert.equal(session_socket(seat1), `${seat1}/i3/ipc-socket`)
})

await test('a per-display session lock lets one user run sessions on multiple seats', async () => {
  const root = await temp_root()
  const one = session_lock_path(root, 1)
  const two = session_lock_path(root, 2)
  assert.notEqual(one, two)
  assert.ok(
    (await write_session_lock(one, { pid: 101, display: 1, session: 'dominux', seat: 'seat0', version: '1' })).ok,
  )
  assert.ok(
    (await write_session_lock(two, { pid: 202, display: 2, session: 'dominux', seat: 'seat1', version: '1' })).ok,
  )
  const locks = await list_session_locks(root)
  assert.equal(locks.length, 2)
  assert.deepEqual(locks.map((entry) => entry.display), [1, 2])
  assert.equal((await read_session_lock(two)).lock.pid, 202)
  await clear_session_lock(one)
  assert.equal((await read_session_lock(one)).ok, false)
  assert.equal((await read_session_lock(two)).lock.pid, 202)
  await clear_session_lock(two)
  await cleanup()
})

await test('PAM session env never overwrites the seat, VT or display of the session', () => {
  const seat = seat_descriptor({ flags: { seat: 'seat1', display: 2, vt: 2, vtMode: 'seat', session: 'minimal' } })
  const child = {
    set: session_environment(
      { name: 'alice', uid: 1000, gid: 1000, home: '/home/alice', shell: '/bin/bash' },
      2,
      '/run/dominux/seats/seat1/auth/user-abc',
      seat,
    ),
    unset: [],
  }
  const pam = [
    ['XDG_SESSION_ID', '11'],
    ['DISPLAY', ':9'],
    ['XDG_SEAT', 'seat9'],
    ['XDG_VTNR', '9'],
    ['XDG_RUNTIME_DIR', '/run/user/1000'],
    ['XAUTHORITY', '/tmp/other'],
  ]
  const merged = merge_pam_env(child, pam)
  assert.equal(merged.set.XDG_SESSION_ID, '11')
  assert.equal(merged.set.DISPLAY, ':2')
  assert.equal(merged.set.XDG_SEAT, 'seat1')
  assert.equal(merged.set.XDG_VTNR, '2')
  assert.equal(merged.set.XDG_RUNTIME_DIR, child.set.XDG_RUNTIME_DIR)
  assert.equal(pam_env(pam).XDG_SEAT, undefined)
  assert.equal(pam_env(pam).DISPLAY, undefined)
  assert.equal(pam_env(pam).XDG_VTNR, undefined)
})

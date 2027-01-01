// console — the 80x25 screen parser, the scrolling diff and the change check.

import { assert, test } from 'test:runner'
import {
  CONSOLE_COLS,
  console_lines,
  CONSOLE_ROWS,
  create_console_source,
  load_ioctl,
  new_lines,
  parse_screen,
  read_console,
  tail_lines,
} from '../src/backend/console.js'

const SCREEN = (lines) =>
  Array.from({ length: CONSOLE_ROWS }, (_, row) => String(lines[row] ?? '').padEnd(CONSOLE_COLS)).join('')

await test('a screen is 80 columns per row and trailing blanks are trimmed', () => {
  const rows = parse_screen(SCREEN(['Linux version 6.1', '', 'Started sshd.service']))
  assert.equal(rows.length, CONSOLE_ROWS)
  assert.equal(rows[0], 'Linux version 6.1')
  assert.equal(rows[1], '')
  assert.equal(rows[2], 'Started sshd.service')
})

await test('control bytes become spaces and never leak NULs', () => {
  const bytes = new Uint8Array(CONSOLE_COLS * 2)
  bytes.set(new TextEncoder().encode('kernel\0line'))
  const rows = parse_screen(bytes, { rows: 2, cols: CONSOLE_COLS })
  assert.equal(rows[0], 'kernel line')
  assert.equal(rows[1], '')
})

await test('the non-empty tail drops blank rows without reordering', () => {
  const screen = ['', 'one', '', 'two', '']
  assert.deepEqual(tail_lines(screen), ['one', 'two'])
})

await test('kernel timestamp rows survive the console tail for the boot current line', () => {
  const rows = parse_screen(SCREEN([
    '[    0.000000] Linux version 6.1.0-dominux',
    'Starting NetworkManager.service...',
  ]))
  assert.deepEqual(tail_lines(rows), [
    '[    0.000000] Linux version 6.1.0-dominux',
    'Starting NetworkManager.service...',
  ])
  assert.deepEqual(new_lines(['[    0.000000] Linux version 6.1.0-dominux'], tail_lines(rows)), [
    'Starting NetworkManager.service...',
  ])
})

await test('a scrolled screen yields only the new bottom line', () => {
  const before = ['one', 'two', 'three']
  const after = ['two', 'three', 'four']
  assert.deepEqual(new_lines(before, after), ['four'])
  assert.deepEqual(new_lines(before, before), [])
  assert.deepEqual(new_lines(before, ['unrelated']), ['unrelated'])
})

await test('read_console falls back from vcs1 to the active VT', async () => {
  const seen = []
  const read = (path) => {
    seen.push(path)
    if (path === '/sys/class/tty/tty0/active') return Promise.resolve('tty2\n')
    if (path === '/dev/vcs1') return Promise.reject(new Error('not readable'))
    if (path === '/dev/vcs2') return Promise.resolve(SCREEN(['console text']))
    return Promise.reject(new Error('missing'))
  }
  const rows = await read_console({ read })
  assert.deepEqual(seen, ['/sys/class/tty/tty0/active', '/dev/vcs1', '/dev/vcs2'])
  assert.equal(rows[0], 'console text')
})

await test('read_console ends at /dev/console and returns no rows when all fail', async () => {
  const seen = []
  const read = (path) => {
    seen.push(path)
    if (path === '/sys/class/tty/tty0/active') return Promise.reject(new Error('no sysfs'))
    return Promise.reject(new Error('missing'))
  }
  assert.deepEqual(await read_console({ read }), [])
  assert.deepEqual(seen, ['/sys/class/tty/tty0/active', '/dev/vcs1', '/dev/console'])
})

await test('console_lines returns the non-empty tail of the live screen', async () => {
  const read = () => Promise.resolve(SCREEN(['', 'Started a.service', '']))
  assert.deepEqual(await console_lines({ read, active: () => Promise.resolve(null) }), ['Started a.service'])
})

await test('the console source only reports a changed screen', async () => {
  let screen = ['one']
  const source = create_console_source({ read: () => Promise.resolve(screen), interval_ms: 0 })
  assert.deepEqual(await source.poll(0), ['one'])
  assert.equal(await source.poll(1), null, 'an unchanged screen is not re-reported')
  screen = ['one', 'two']
  assert.deepEqual(await source.poll(2), ['two'])
})

await test('a read failure is a null poll, not a throw', async () => {
  const source = create_console_source({ read: () => Promise.reject(new Error('no vcs')), interval_ms: 0 })
  assert.equal(await source.poll(0), null)
})

await test('load_ioctl lazily binds scalar ioctls through the shim', async () => {
  const calls = []
  const loader = async () => ({
    ioctl_val: (fd, request, value) => {
      calls.push([fd, request, value])
      return 0
    },
    ioctl: () => -1,
  })
  const ioctl = await load_ioctl(loader)
  assert.equal(ioctl(5, 0x5606, 2), 0)
  assert.deepEqual(calls, [[5, 0x5606, 2]])
  assert.equal(await load_ioctl(loader), ioctl, 'the lazy loader is cached per loader')
  const fallback = await load_ioctl(async () => ({ ioctl: () => 9 }))
  assert.equal(fallback(1, 2, 3), 9)
})

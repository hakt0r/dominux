import { assert, test } from 'test:runner'
import { readFile } from 'rt:io'

const source = (file) => readFile(new URL(file, import.meta.url).pathname, { encoding: 'utf8' })

await test('sock.js uses runtime sockets and keeps no shim or shell bridge', async () => {
  const text = await source('../src/backend/sock.js')
  const banned = [
    './shim.js',
    'load_shim',
    'shim.',
    'socket_unix',
    'bind_unix',
    'listen_unix',
    'socket_dgram_unix',
    'bind_dgram_unix',
    'send_dgram_unix',
    'set_timeout',
    'dup3',
    'getpid',
    '/bin/sh',
    '/bin/nc',
    'socat',
    'ncat',
    'child_process',
    'execSync',
  ]
  for (const token of banned) assert.ok(!text.includes(token), `sock.js still references ${token}`)
  for (const used of ["from 'rt:net'", "from 'rt:os'", "from 'rt:process'", 'unix.connect', 'unix.listen', 'waitAny', 'Command']) {
    assert.ok(text.includes(used), `sock.js no longer uses ${used}`)
  }
})

await test('askpass and pw notify use rt:net datagrams instead of shim socket helpers', async () => {
  for (const file of ['../src/backend/askpass.js', '../src/audio/pw/mem.js']) {
    const text = await source(file)
    assert.ok(text.includes("from 'rt:net'"), `${file} uses rt:net`)
    for (const token of ['load_shim', 'socket_dgram_unix', 'bind_dgram_unix', 'send_dgram_unix']) {
      assert.ok(!text.includes(token), `${file} still references ${token}`)
    }
  }
})

await test('the native shim no longer exports legacy socket, datagram, dup or process helpers', async () => {
  const socket = await source('../native/shim_socket.c')
  for (const name of [
    'dx_socket_unix',
    'dx_bind_unix',
    'dx_socket_dgram_unix',
    'dx_bind_dgram_unix',
    'dx_send_dgram_unix',
    'dx_socket_tcp',
    'dx_bind_tcp',
    'dx_bind_tcp_host',
    'dx_peer_addr',
  ]) {
    assert.ok(!socket.includes(name), `shim_socket.c still exports ${name}`)
  }
  assert.ok(socket.includes('dx_peer_cred'), 'shim_socket.c keeps the SO_PEERCRED kernel primitive')
  const io = await source('../native/shim_io.c')
  for (const name of [
    'dx_listen',
    'dx_accept',
    'dx_connect_unix',
    'dx_set_timeout',
    'dx_recv',
    'dx_send',
    'dx_recv_fds',
    'dx_send_fds',
    'dx_poll',
  ]) {
    assert.ok(!io.includes(name), `shim_io.c still exports ${name}`)
  }
  assert.ok(io.includes('dx_set_nonblock'), 'shim_io.c keeps the kernel nonblock primitive')
  const proc = await source('../native/shim_proc.c')
  for (const name of ['dx_getpid', 'dx_getuid', 'dx_kill', 'dx_wait_status', 'dx_spawn_activated']) {
    assert.ok(!proc.includes(name), `shim_proc.c still exports ${name}`)
  }
  const base = await source('../native/dominux_shim.c')
  for (const name of ['dx_dup(', 'dx_dup3(']) assert.ok(!base.includes(name), `dominux_shim.c still exports ${name}`)
  const header = await source('../native/dominux_shim.h')
  for (const name of [
    'dx_socket_unix',
    'dx_bind_unix',
    'dx_socket_dgram_unix',
    'dx_bind_dgram_unix',
    'dx_send_dgram_unix',
    'dx_socket_tcp',
    'dx_bind_tcp',
    'dx_bind_tcp_host',
    'dx_set_nodelay',
    'dx_peer_addr',
    'dx_listen',
    'dx_accept',
    'dx_connect_unix',
    'dx_set_timeout',
    'dx_recv(',
    'dx_send(',
    'dx_recv_fds',
    'dx_send_fds',
    'dx_poll',
    'dx_dup(',
    'dx_dup3',
    'dx_getpid',
    'dx_getuid',
    'dx_kill',
    'dx_wait_status',
    'dx_spawn_activated',
  ]) {
    assert.ok(!header.includes(name), `dominux_shim.h still declares ${name}`)
  }
  const shim = await source('../src/backend/shim.js')
  for (const name of [
    'socket_unix',
    'bind_unix',
    'socket_dgram_unix',
    'bind_dgram_unix',
    'send_dgram_unix',
    'set_timeout',
    'dup3',
    'getpid',
    'socket_tcp',
    'bind_tcp',
    'bind_tcp_host',
    'peer_addr',
    'dup',
    'listen',
    'accept',
    'set_nodelay',
    'connect_unix',
    'recv',
    'send',
    'recv_fds',
    'send_fds',
    'poll',
  ]) {
    assert.ok(!new RegExp(`(^|\\n)\\s*${name}:`).test(shim), `shim.js still binds ${name}`)
  }
  assert.ok(shim.includes('peer_cred:'), 'shim.js keeps peer_cred')
  assert.ok(shim.includes('set_nonblock:'), 'shim.js keeps set_nonblock')
})

await test('the X11 TCP peer address comes from the rt:net stream, not the shim', async () => {
  const peer = await source('../src/server/peer.js')
  for (const token of ['load_shim', 'shim.', '.peer_addr(']) {
    assert.ok(!peer.includes(token), `peer.js still references ${token}`)
  }
  assert.ok(peer.includes('peerAddress'), 'peer.js reads the stream peer address')
})

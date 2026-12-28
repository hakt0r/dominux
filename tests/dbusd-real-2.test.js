import { assert, test } from 'test:runner'
import { Command, execPath } from 'rt:process'
import { chmod, mkdir, readFile, remove, stat, writeFile } from 'rt:io'
import 'rt:ffi'
import { connect } from '../src/dbus/bus.js'
import { close as close_fd } from '../src/backend/sock.js'
import { pump } from '../src/service/log.js'
import {
  BUS_URL,
  CLI_ENTRY,
  compiler,
  EXE_MODULES,
  FULL_MODULES,
  GUID_PATTERN,
  has_tool,
  libdbus,
  present,
  run,
  SHIM,
  skip,
  sleep,
  start_worker,
  temp_dir,
  tool_help,
  until,
  wait_path,
  with_worker,
} from './dbusd-real-helpers.js'
await test('a temporary .service file activates a real service on the built-in bus', async () => {
  const prepare = async (root) => {
    const helper = `${root}/helper.mjs`
    await writeFile(
      helper,
      [
        `import { exit } from 'rt:os'`,
        `import { connect } from ${JSON.stringify(BUS_URL)}`,
        `const bus = await connect()`,
        `if (bus instanceof Error) { console.error(bus.message); exit(1) }`,
        `bus.on({ type: 'method_call', path: '/org/example/Helper', interface: 'org.example.Helper', member: 'Quit' }, async (info) => {`,
        `  await bus.send({ type: 'method_return', destination: info.sender, replySerial: info.serial, signature: '', body: [] })`,
        `  await bus.close()`,
        `  exit(0)`,
        `})`,
        `const reply = await bus.request_name('org.example.RealActivated')`,
        `if (reply instanceof Error) { console.error(reply.message); exit(1) }`,
        `for (;;) await bus.pump({ timeout: 100 })`,
        '',
      ].join('\n'),
    )
    await writeFile(
      `${root}/services/org.example.RealActivated.service`,
      [
        '[D-BUS Service]',
        'Name=org.example.RealActivated',
        `Exec=${execPath()} run ${helper}`,
        '',
      ].join('\n'),
    )
  }
  await with_worker('activate', async ({ root, address }) => {
    let started
    if (present.gdbus) {
      const result = await run('gdbus', [
        'call',
        '--address',
        address,
        '--dest',
        'org.freedesktop.DBus',
        '--object-path',
        '/org/freedesktop/DBus',
        '--method',
        'org.freedesktop.DBus.StartServiceByName',
        'org.example.RealActivated',
        '0',
      ])
      assert.equal(result.code, 0, result.stderr)
      assert.match(result.stdout, /uint32 1/)
      started = true
    } else if (present['dbus-send']) {
      const result = await run('dbus-send', [
        `--bus=${address}`,
        '--print-reply',
        '--dest=org.freedesktop.DBus',
        '/org/freedesktop/DBus',
        'org.freedesktop.DBus.StartServiceByName',
        'string:org.example.RealActivated',
        'uint32:0',
      ])
      assert.equal(result.code, 0, result.stderr)
      assert.match(result.stdout, /uint32 1/)
      started = true
    } else {
      const bus = await connect({ address, timeout: 3000 })
      const result = bus instanceof Error ? bus : await bus.call({
        destination: 'org.freedesktop.DBus',
        path: '/org/freedesktop/DBus',
        interface: 'org.freedesktop.DBus',
        member: 'StartServiceByName',
        signature: 'su',
        body: ['org.example.RealActivated', 0],
      })
      if (!(bus instanceof Error)) await bus.close()
      assert.deepEqual(result, [1], result?.message)
      started = true
    }
    assert.equal(started, true)

    const bus = await connect({ address, timeout: 3000 })
    assert.ok(!(bus instanceof Error), bus?.message)
    try {
      const listed = await bus.call({
        destination: 'org.freedesktop.DBus',
        path: '/org/freedesktop/DBus',
        interface: 'org.freedesktop.DBus',
        member: 'ListNames',
      })
      assert.ok(
        Array.isArray(listed) && Array.isArray(listed[0]) && listed[0].includes('org.example.RealActivated'),
        JSON.stringify(listed),
      )
      const quit = await bus.call({
        destination: 'org.example.RealActivated',
        path: '/org/example/Helper',
        interface: 'org.example.Helper',
        member: 'Quit',
      })
      assert.ok(!(quit instanceof Error), quit?.message)
      const gone = await until(async () => {
        const reply = await bus.call({
          destination: 'org.freedesktop.DBus',
          path: '/org/freedesktop/DBus',
          interface: 'org.freedesktop.DBus',
          member: 'NameHasOwner',
          signature: 's',
          body: ['org.example.RealActivated'],
        })
        return Array.isArray(reply) && reply[0] === false
      }, 3000)
      assert.equal(gone, true)
    } finally {
      await bus.close()
    }
  }, prepare)
})
if (compiler === null || !libdbus) {
  skip('libdbus C fd-passing probe', compiler === null ? 'no C compiler' : 'libdbus-1 pkg-config missing')
} else {
  await test('a libdbus C client passes and receives a unix fd through the built-in bus', async () => {
    await with_worker('fdprobe', async ({ root, address }) => {
      const flags = await run('pkg-config', ['--cflags', '--libs', 'dbus-1'])
      assert.equal(flags.code, 0, flags.stderr)
      const source = `${root}/fd_probe.c`
      const binary = `${root}/fd_probe`
      await writeFile(
        source,
        [
          '#define _GNU_SOURCE',
          '#include <dbus/dbus.h>',
          '#include <fcntl.h>',
          '#include <stdio.h>',
          '#include <stdlib.h>',
          '#include <string.h>',
          '#include <unistd.h>',
          'int main(int argc, char **argv) {',
          '  if (argc < 2) return 2;',
          '  DBusError err; dbus_error_init(&err);',
          '  DBusConnection *c = dbus_connection_open_private(argv[1], &err);',
          '  if (!c) { fprintf(stderr, "open: %s\\n", err.message); return 1; }',
          '  if (!dbus_bus_register(c, &err)) { fprintf(stderr, "register: %s\\n", err.message); return 1; }',
          '  char path[] = "/tmp/dom-fd-probe-XXXXXX";',
          '  int fd = mkstemp(path);',
          '  if (fd < 0) return 1;',
          '  if (write(fd, "fd-ok", 5) != 5) return 1;',
          '  lseek(fd, 0, SEEK_SET);',
          '  DBusMessage *m = dbus_message_new_method_call("org.example.FdPeer", "/probe", "org.example.FdProbe", "SendFd");',
          '  if (!dbus_message_append_args(m, DBUS_TYPE_UNIX_FD, &fd, DBUS_TYPE_INVALID)) return 1;',
          '  DBusMessage *r = dbus_connection_send_with_reply_and_block(c, m, 5000, &err);',
          '  if (!r) { fprintf(stderr, "call: %s\\n", err.message); return 1; }',
          '  int out = -1;',
          '  if (!dbus_message_get_args(r, &err, DBUS_TYPE_UNIX_FD, &out, DBUS_TYPE_INVALID)) { fprintf(stderr, "args: %s\\n", err.message); return 1; }',
          '  char buf[16] = {0};',
          '  ssize_t n = read(out, buf, sizeof(buf) - 1);',
          '  unlink(path);',
          '  dbus_message_unref(r); dbus_message_unref(m);',
          '  dbus_connection_close(c); dbus_connection_unref(c);',
          '  if (n != 5 || strncmp(buf, "fd-ok", 5) != 0) { fprintf(stderr, "bad fd payload: %s\\n", buf); return 1; }',
          '  printf("fd-ok\\n");',
          '  return 0;',
          '}',
          '',
        ].join('\n'),
      )
      const built = await run(compiler, [
        '-O2',
        '-o',
        binary,
        source,
        ...flags.stdout.trim().split(/\s+/).filter(Boolean),
      ])
      assert.equal(built.code, 0, built.stderr)

      const peer = await connect({ address, timeout: 3000, unix_fd: true })
      assert.ok(!(peer instanceof Error), peer?.message)
      try {
        const owned = await peer.request_name('org.example.FdPeer')
        assert.deepEqual(owned, { code: 1 })
        peer.on(
          { type: 'method_call', path: '/probe', interface: 'org.example.FdProbe', member: 'SendFd' },
          async (info) => {
            const fds = Array.isArray(info.fds) ? info.fds : []
            await peer.send({
              type: 'method_return',
              destination: info.sender,
              replySerial: info.serial,
              signature: fds.length > 0 ? 'h' : '',
              body: fds.length > 0 ? [0] : [],
              fds,
            })
            for (const fd of fds) await close_fd(fd)
          },
        )
        let pumping = true
        const pump_loop = (async () => {
          while (pumping) await peer.pump({ timeout: 20 })
        })()
        try {
          const result = await run(binary, [address])
          assert.equal(result.code, 0, result.stderr)
          assert.match(result.stdout, /fd-ok/)
        } finally {
          pumping = false
          await peer.close()
          await pump_loop.catch(() => null)
        }
      } finally {
        await peer.close()
      }
    })
  })
}

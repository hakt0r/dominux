import { test, assert } from 'test:runner'
import { Command, execPath } from 'rt:process'
import { mkdir, readFile, remove, stat, writeFile, chmod } from 'rt:io'
import 'rt:ffi'
import { connect } from '../src/dbus/bus.js'
import { close as close_fd } from '../src/backend/sock.js'
import { pump } from '../src/service/log.js'

const CLI_ENTRY = new URL('../tools/dominux.js', import.meta.url).pathname
const SHIM = new URL('../native/libdominux.so', import.meta.url).pathname
const BUS_URL = new URL('../src/dbus/bus.js', import.meta.url).href
const EXE_MODULES = `${execPath().replace(/\/[^/]*$/, '')}/modules`
const FULL_MODULES = await stat(EXE_MODULES).catch(() => null) === null ? {} : { JSREX_MODULES: EXE_MODULES }
const GUID_PATTERN = /[0-9a-f]{32}/
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const temp_dir = (label) => `/tmp/dom-dbusd-real-${label}-${Date.now()}-${Math.floor(Math.random() * 1000)}`
const skip = (name, why) => test.skip(`${name} (skipped: ${why})`, () => {})

const run = async (name, args, options = {}) => {
  try {
    return await new Command(name, {
      args,
      stdout: { encoding: 'utf8' },
      stderr: { encoding: 'utf8' },
      stdin: 'null',
      ...options,
    }).output()
  } catch (error) {
    return { code: 127, stdout: '', stderr: error.message }
  }
}

const has_tool = async (name) => (await run(name, ['--help'])).code !== 127
const start_worker = (root) => new Command(execPath(), {
  args: ['run', CLI_ENTRY, 'service', 'exec', 'dbus'],
  env: {
    ...FULL_MODULES,
    DOMINUX_RUNTIME_DIR: root,
    DOMINUX_SERVICE_STATE_DIR: `${root}/state`,
    DOMINUX_SERVICE: 'dbus',
    DOMINUX_SCOPE: 'session',
    DOMINUX_SHIM: SHIM,
    DOMINUX_DBUS_SOCKET: `${root}/bus`,
    DOMINUX_DBUS_SERVICE_DIRS: `${root}/services`,
    DOMINUX_DBUS_POLL_MS: '5',
  },
  stdout: { encoding: 'utf8' },
  stderr: { encoding: 'utf8' },
  stdin: 'null',
}).spawn()

const wait_path = async (path, timeout_ms) => {
  const deadline = Date.now() + timeout_ms
  while (Date.now() < deadline) {
    const info = await stat(path).catch(() => null)
    if (info !== null) return true
    await sleep(10)
  }
  return false
}

const until = async (predicate, timeout_ms = 3000) => {
  const deadline = Date.now() + timeout_ms
  while (Date.now() < deadline) {
    if (await predicate()) return true
    await sleep(25)
  }
  return await predicate()
}

const with_worker = async (label, body, prepare = null) => {
  const root = temp_dir(label)
  let child = null
  try {
    await mkdir(root)
    await mkdir(`${root}/services`)
    if (prepare !== null) await prepare(root)
    child = start_worker(root)
    const socket = `${root}/bus`
    const ready = await wait_path(socket, 3000)
    if (!ready) {
      const status = await Promise.race([child.status, sleep(50).then(() => null)])
      const stderr = child.stderr === null ? '' : await Promise.race([child.stderr.text(), sleep(50).then(() => '')])
      throw new Error(`worker did not bind its socket (status ${JSON.stringify(status)}, stderr ${stderr})`)
    }
    const result = await body({ root, socket, address: `unix:path=${socket}`, child })
    child.kill('SIGTERM')
    const finished = await child.status
    child = null
    assert.equal(finished.code, 0)
    assert.equal(finished.signal, null)
    assert.equal(await stat(socket).catch(() => null), null)
    return result
  } finally {
    if (child !== null) {
      await Promise.resolve().then(() => child.kill('SIGKILL')).catch(() => {})
      await child.status.catch(() => {})
    }
    await remove(root, { recursive: true })
  }
}

const tool_help = await Promise.all(['dbus-send', 'gdbus', 'busctl', 'dbus-monitor', 'pkg-config', 'cc', 'gcc'].map(async (name) => [name, await has_tool(name)]))
const present = Object.fromEntries(tool_help)
const libdbus = present['pkg-config'] ? (await run('pkg-config', ['--exists', 'dbus-1'])).code === 0 : false

if (!present['dbus-send'] || !present.gdbus || !present.busctl) {
  skip('real D-Bus client smoke (dbus-send, gdbus, busctl)', 'dbus-send, gdbus or busctl missing')
} else {
  await test('dbus-send, gdbus and busctl talk to the built-in bus over a real unix socket', async () => {
    await with_worker('smoke', async ({ address }) => {
      const sent = await run('dbus-send', [
        `--bus=${address}`, '--print-reply', '--dest=org.freedesktop.DBus',
        '/org/freedesktop/DBus', 'org.freedesktop.DBus.ListNames',
      ])
      assert.equal(sent.code, 0, sent.stderr)
      assert.match(sent.stdout, /org\.freedesktop\.DBus/)

      const requested = await run('dbus-send', [
        `--bus=${address}`, '--print-reply', '--dest=org.freedesktop.DBus',
        '/org/freedesktop/DBus', 'org.freedesktop.DBus.RequestName',
        'string:org.example.Real', 'uint32:0',
      ])
      assert.equal(requested.code, 0, requested.stderr)
      assert.match(requested.stdout, /uint32 1/)
      const released = await run('dbus-send', [
        `--bus=${address}`, '--print-reply', '--dest=org.freedesktop.DBus',
        '/org/freedesktop/DBus', 'org.freedesktop.DBus.ReleaseName',
        'string:org.example.Real',
      ])
      assert.equal(released.code, 0, released.stderr)
      assert.match(released.stdout, /uint32 2/)
      const gone = await run('dbus-send', [
        `--bus=${address}`, '--print-reply', '--dest=org.freedesktop.DBus',
        '/org/freedesktop/DBus', 'org.freedesktop.DBus.GetNameOwner',
        'string:org.example.Real',
      ])
      assert.notEqual(gone.code, 0)

      const id = await run('gdbus', [
        'call', '--address', address, '--dest', 'org.freedesktop.DBus',
        '--object-path', '/org/freedesktop/DBus', '--method', 'org.freedesktop.DBus.GetId',
      ])
      assert.equal(id.code, 0, id.stderr)
      assert.match(id.stdout, GUID_PATTERN)

      const introspected = await run('gdbus', [
        'introspect', '--address', address, '--dest', 'org.freedesktop.DBus',
        '--object-path', '/org/freedesktop/DBus',
      ])
      assert.equal(introspected.code, 0, introspected.stderr)
      assert.match(introspected.stdout, /org\.freedesktop\.DBus\.Monitoring/)

      const listed = await run('busctl', [`--address=${address}`, 'list'])
      assert.equal(listed.code, 0, listed.stderr)
      assert.match(listed.stdout, /org\.freedesktop\.DBus/)

      const status = await run('busctl', [`--address=${address}`, 'status', 'org.freedesktop.DBus'])
      assert.equal(status.code, 0, status.stderr)
      assert.match(status.stdout, /PID=\d+/)

      const tree = await run('busctl', [`--address=${address}`, 'tree', 'org.freedesktop.DBus'])
      assert.equal(tree.code, 0, tree.stderr)
      assert.match(tree.stdout, /\/org\/freedesktop\/DBus/)

      const introspect = await run('busctl', [`--address=${address}`, 'introspect', 'org.freedesktop.DBus', '/org/freedesktop/DBus'])
      assert.equal(introspect.code, 0, introspect.stderr)
      assert.match(introspect.stdout, /org\.freedesktop\.DBus\.Monitoring/)
    })
  })
}

if (!present['dbus-monitor']) {
  skip('dbus-monitor observes bus traffic', 'dbus-monitor missing')
} else {
  await test('dbus-monitor observes NameOwnerChanged on the built-in bus', async () => {
    await with_worker('monitor', async ({ root, address }) => {
      const monitor = new Command('dbus-monitor', {
        args: ['--address', address, "type='signal',interface='org.freedesktop.DBus',member='NameOwnerChanged'"],
        stdout: 'piped',
        stderr: 'piped',
        stdin: 'null',
      }).spawn()
      const log = `${root}/monitor.log`
      const err = `${root}/monitor.err`
      pump(monitor.stdout, log).catch(() => null)
      pump(monitor.stderr, err).catch(() => null)
      try {
        await sleep(300)
        const owned = await run('dbus-send', [
          `--bus=${address}`, '--print-reply', '--dest=org.freedesktop.DBus',
          '/org/freedesktop/DBus', 'org.freedesktop.DBus.RequestName',
          'string:org.example.Monitored', 'uint32:0',
        ])
        assert.equal(owned.code, 0, owned.stderr)
        const seen = await until(async () => {
          const text = await readFile(log, { encoding: 'utf8' }).catch(() => '')
          return text.includes('NameOwnerChanged') && text.includes('org.example.Monitored')
        }, 3000)
        const text = await readFile(log, { encoding: 'utf8' }).catch(() => '')
        assert.equal(seen, true, `monitor saw nothing: ${text} ${await readFile(err, { encoding: 'utf8' }).catch(() => '')}`)
      } finally {
        await Promise.resolve().then(() => monitor.kill('SIGTERM')).catch(() => null)
        await monitor.status.catch(() => null)
      }
    })
  })
}

await test('a temporary .service file activates a real service on the built-in bus', async () => {
  const prepare = async (root) => {
    const helper = `${root}/helper.mjs`
    await writeFile(helper, [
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
    ].join('\n'))
    await writeFile(`${root}/services/org.example.RealActivated.service`, [
      '[D-BUS Service]',
      'Name=org.example.RealActivated',
      `Exec=${execPath()} run ${helper}`,
      '',
    ].join('\n'))
  }
  await with_worker('activate', async ({ root, address }) => {
    let started
    if (present.gdbus) {
      const result = await run('gdbus', [
        'call', '--address', address, '--dest', 'org.freedesktop.DBus',
        '--object-path', '/org/freedesktop/DBus', '--method', 'org.freedesktop.DBus.StartServiceByName',
        'org.example.RealActivated', '0',
      ])
      assert.equal(result.code, 0, result.stderr)
      assert.match(result.stdout, /uint32 1/)
      started = true
    } else if (present['dbus-send']) {
      const result = await run('dbus-send', [
        `--bus=${address}`, '--print-reply', '--dest=org.freedesktop.DBus',
        '/org/freedesktop/DBus', 'org.freedesktop.DBus.StartServiceByName',
        'string:org.example.RealActivated', 'uint32:0',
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
      assert.ok(Array.isArray(listed) && Array.isArray(listed[0]) && listed[0].includes('org.example.RealActivated'), JSON.stringify(listed))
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

const compiler = present.cc ? 'cc' : present.gcc ? 'gcc' : null
if (compiler === null || !libdbus) {
  skip('libdbus C fd-passing probe', compiler === null ? 'no C compiler' : 'libdbus-1 pkg-config missing')
} else {
  await test('a libdbus C client passes and receives a unix fd through the built-in bus', async () => {
    await with_worker('fdprobe', async ({ root, address }) => {
      const flags = await run('pkg-config', ['--cflags', '--libs', 'dbus-1'])
      assert.equal(flags.code, 0, flags.stderr)
      const source = `${root}/fd_probe.c`
      const binary = `${root}/fd_probe`
      await writeFile(source, [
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
      ].join('\n'))
      const built = await run(compiler, ['-O2', '-o', binary, source, ...flags.stdout.trim().split(/\s+/).filter(Boolean)])
      assert.equal(built.code, 0, built.stderr)

      const peer = await connect({ address, timeout: 3000, unix_fd: true })
      assert.ok(!(peer instanceof Error), peer?.message)
      try {
        const owned = await peer.request_name('org.example.FdPeer')
        assert.deepEqual(owned, { code: 1 })
        peer.on({ type: 'method_call', path: '/probe', interface: 'org.example.FdProbe', member: 'SendFd' }, async (info) => {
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
        })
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

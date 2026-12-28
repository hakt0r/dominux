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
if (!present['dbus-send'] || !present.gdbus || !present.busctl) {
  skip('real D-Bus client smoke (dbus-send, gdbus, busctl)', 'dbus-send, gdbus or busctl missing')
} else {
  await test('dbus-send, gdbus and busctl talk to the built-in bus over a real unix socket', async () => {
    await with_worker('smoke', async ({ address }) => {
      const sent = await run('dbus-send', [
        `--bus=${address}`,
        '--print-reply',
        '--dest=org.freedesktop.DBus',
        '/org/freedesktop/DBus',
        'org.freedesktop.DBus.ListNames',
      ])
      assert.equal(sent.code, 0, sent.stderr)
      assert.match(sent.stdout, /org\.freedesktop\.DBus/)

      const requested = await run('dbus-send', [
        `--bus=${address}`,
        '--print-reply',
        '--dest=org.freedesktop.DBus',
        '/org/freedesktop/DBus',
        'org.freedesktop.DBus.RequestName',
        'string:org.example.Real',
        'uint32:0',
      ])
      assert.equal(requested.code, 0, requested.stderr)
      assert.match(requested.stdout, /uint32 1/)
      const released = await run('dbus-send', [
        `--bus=${address}`,
        '--print-reply',
        '--dest=org.freedesktop.DBus',
        '/org/freedesktop/DBus',
        'org.freedesktop.DBus.ReleaseName',
        'string:org.example.Real',
      ])
      assert.equal(released.code, 0, released.stderr)
      assert.match(released.stdout, /uint32 2/)
      const gone = await run('dbus-send', [
        `--bus=${address}`,
        '--print-reply',
        '--dest=org.freedesktop.DBus',
        '/org/freedesktop/DBus',
        'org.freedesktop.DBus.GetNameOwner',
        'string:org.example.Real',
      ])
      assert.notEqual(gone.code, 0)

      const id = await run('gdbus', [
        'call',
        '--address',
        address,
        '--dest',
        'org.freedesktop.DBus',
        '--object-path',
        '/org/freedesktop/DBus',
        '--method',
        'org.freedesktop.DBus.GetId',
      ])
      assert.equal(id.code, 0, id.stderr)
      assert.match(id.stdout, GUID_PATTERN)

      const introspected = await run('gdbus', [
        'introspect',
        '--address',
        address,
        '--dest',
        'org.freedesktop.DBus',
        '--object-path',
        '/org/freedesktop/DBus',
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

      const introspect = await run('busctl', [
        `--address=${address}`,
        'introspect',
        'org.freedesktop.DBus',
        '/org/freedesktop/DBus',
      ])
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
          `--bus=${address}`,
          '--print-reply',
          '--dest=org.freedesktop.DBus',
          '/org/freedesktop/DBus',
          'org.freedesktop.DBus.RequestName',
          'string:org.example.Monitored',
          'uint32:0',
        ])
        assert.equal(owned.code, 0, owned.stderr)
        const seen = await until(async () => {
          const text = await readFile(log, { encoding: 'utf8' }).catch(() => '')
          return text.includes('NameOwnerChanged') && text.includes('org.example.Monitored')
        }, 3000)
        const text = await readFile(log, { encoding: 'utf8' }).catch(() => '')
        assert.equal(
          seen,
          true,
          `monitor saw nothing: ${text} ${await readFile(err, { encoding: 'utf8' }).catch(() => '')}`,
        )
      } finally {
        await Promise.resolve().then(() => monitor.kill('SIGTERM')).catch(() => null)
        await monitor.status.catch(() => null)
      }
    })
  })
}

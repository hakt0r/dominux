import { assert, test } from 'test:runner'
import { remove } from 'rt:io'
import { tcp, unix } from 'rt:net'
import {
  AUTH_MODES,
  COOKIE_AUTH,
  format_host_port,
  is_loopback_host,
  is_wildcard_host,
  mesh_bind_policy,
  MESH_DEFAULT_BIND_HOST,
  NO_AUTH,
  parse_bind_host,
  parse_host_port,
  parse_x11_bind_flags,
  resolve_x11_bind_host,
  validate_bind_host,
  x11_auth_policy,
  X11_DEFAULT_BIND_HOST,
} from '../src/mesh/bind.js'
import { normalize_config, validate_config } from '../src/mesh/config.js'
import { merge_config } from '../src/config.js'
import { run } from '../tools/cli/mesh.js'
import { prepare_x_adapters } from '../src/mesh/service.js'

await test('bind host parsing handles IPv4, IPv6, hostnames, wildcards and invalid text', () => {
  assert.deepEqual(parse_bind_host('127.0.0.1'), {
    host: '127.0.0.1',
    family: 'ipv4',
    loopback: true,
    wildcard: false,
  })
  assert.deepEqual(parse_bind_host('100.64.0.1'), {
    host: '100.64.0.1',
    family: 'ipv4',
    loopback: false,
    wildcard: false,
  })
  assert.deepEqual(parse_bind_host('0.0.0.0'), {
    host: '0.0.0.0',
    family: 'wildcard',
    loopback: false,
    wildcard: true,
  })
  assert.deepEqual(parse_bind_host('[::1]'), {
    host: '::1',
    family: 'ipv6',
    loopback: true,
    wildcard: false,
  })
  assert.deepEqual(parse_bind_host('::'), {
    host: '::',
    family: 'wildcard',
    loopback: false,
    wildcard: true,
  })
  assert.deepEqual(parse_bind_host('2001:db8::1'), {
    host: '2001:db8::1',
    family: 'ipv6',
    loopback: false,
    wildcard: false,
  })
  assert.equal(parse_bind_host('localhost').loopback, true)
  assert.equal(parse_bind_host('wg0.example').family, 'hostname')
  assert.equal(parse_bind_host('*').wildcard, true)
  assert.equal(parse_bind_host('999.1.1.1'), null)
  assert.equal(parse_bind_host('bad host'), null)
  assert.equal(parse_bind_host('::1::2'), null)
  assert.equal(parse_bind_host(''), null)
  assert.equal(parse_bind_host(null), null)
  assert.equal(validate_bind_host('127.0.0.1').ok, true)
  assert.equal(validate_bind_host('nope:1').ok, false)
  assert.ok(validate_bind_host(null).errors[0].includes('invalid bind host'))
  assert.equal(is_wildcard_host('0.0.0.0'), true)
  assert.equal(is_wildcard_host('::'), true)
  assert.equal(is_wildcard_host('127.0.0.1'), false)
  assert.equal(is_loopback_host('::1'), true)
  assert.equal(format_host_port('::1', 6001), '[::1]:6001')
  assert.equal(format_host_port('127.0.0.1', 6001), '127.0.0.1:6001')
  assert.deepEqual(parse_host_port('[::1]:7444'), { host: '::1', port: 7444, text: '[::1]:7444' })
})

await test('X11 auth policy requires cookie and access control on non-loopback binds', () => {
  assert.equal(X11_DEFAULT_BIND_HOST, '0.0.0.0')
  assert.deepEqual(AUTH_MODES, [COOKIE_AUTH, NO_AUTH])
  const loopback = x11_auth_policy({ host: '127.0.0.1' })
  assert.equal(loopback.ok, true)
  assert.equal(loopback.loopback, true)
  assert.equal(loopback.cookie_required, true)
  assert.equal(loopback.access_control_required, false)
  assert.deepEqual(loopback.errors, [])
  const noauth_loop = x11_auth_policy({ host: '127.0.0.1', noauth: true })
  assert.equal(noauth_loop.ok, true)
  assert.equal(noauth_loop.auth, NO_AUTH)
  assert.ok(noauth_loop.warnings.some((line) => line.includes('local testing')))
  const remote = x11_auth_policy({ host: '100.64.0.1' })
  assert.equal(remote.ok, true)
  assert.equal(remote.loopback, false)
  assert.equal(remote.cookie_required, true)
  assert.equal(remote.access_control_required, true)
  assert.deepEqual(remote.errors, [])
  const wildcard = x11_auth_policy({ host: '0.0.0.0' })
  assert.equal(wildcard.ok, true)
  assert.equal(wildcard.wildcard, true)
  assert.ok(wildcard.warnings.some((line) => line.includes('0.0.0.0')))
  const no_cookie = x11_auth_policy({ host: '100.64.0.1', noauth: true })
  assert.equal(no_cookie.ok, false)
  assert.ok(no_cookie.errors.some((line) => line.includes('MIT-MAGIC-COOKIE-1')))
  const auth_none = x11_auth_policy({ host: '100.64.0.1', auth: 'none' })
  assert.equal(auth_none.ok, false)
  assert.ok(auth_none.errors.some((line) => line.includes('MIT-MAGIC-COOKIE-1')))
  const no_file = x11_auth_policy({ host: '100.64.0.1', authFile: null })
  assert.equal(no_file.ok, false)
  assert.ok(no_file.errors.some((line) => line.includes('Xauthority')))
  const open_hosts = x11_auth_policy({ host: '100.64.0.1', xhostOpen: true })
  assert.equal(open_hosts.ok, false)
  assert.ok(open_hosts.errors.some((line) => line.includes('access control')))
  const no_acl = x11_auth_policy({ host: '100.64.0.1', accessControl: false })
  assert.equal(no_acl.ok, false)
  const bad_auth = x11_auth_policy({ host: '127.0.0.1', auth: 'password' })
  assert.equal(bad_auth.ok, false)
  const conflict = x11_auth_policy({ host: '127.0.0.1', auth: 'cookie', noauth: true })
  assert.equal(conflict.ok, false)
  const unix_only = x11_auth_policy({ listenTcp: false })
  assert.equal(unix_only.ok, true)
  assert.deepEqual(unix_only.errors, [])
  const ipv6_loop = x11_auth_policy({ host: '::1' })
  assert.equal(ipv6_loop.ok, true)
  assert.equal(ipv6_loop.family, 'ipv6')
  assert.equal(ipv6_loop.loopback, true)
})

await test('mesh bind policy defaults to loopback and warns for network or wildcard binds', () => {
  assert.equal(MESH_DEFAULT_BIND_HOST, '127.0.0.1')
  const local = mesh_bind_policy({ listen: '127.0.0.1:7444' })
  assert.equal(local.ok, true)
  assert.equal(local.loopback, true)
  assert.equal(local.token_auth_required, true)
  assert.deepEqual(local.warnings, [])
  const remote = mesh_bind_policy({ listen: '100.64.0.1:7444' })
  assert.equal(remote.ok, true)
  assert.equal(remote.loopback, false)
  assert.equal(remote.host, '100.64.0.1')
  assert.equal(remote.port, 7444)
  assert.ok(remote.warnings.some((line) => line.includes('WireGuard')))
  const wildcard = mesh_bind_policy({ listen: '0.0.0.0:7444' })
  assert.equal(wildcard.ok, true)
  assert.equal(wildcard.wildcard, true)
  assert.ok(wildcard.warnings.some((line) => line.includes('wildcard')))
  const forced_local = mesh_bind_policy({ listen: '100.64.0.1:7444', allow_non_loopback: false })
  assert.equal(forced_local.ok, false)
  assert.ok(forced_local.errors[0].includes('not loopback'))
  const disabled = mesh_bind_policy({ listen: '100.64.0.1:7444', listen_enabled: false })
  assert.equal(disabled.ok, true)
  assert.equal(disabled.host, null)
  assert.equal(mesh_bind_policy({ listen: 'bad' }).ok, false)
  assert.equal(mesh_bind_policy({ listen: '999.1.1.1:7444' }).ok, false)
})

await test('mesh config accepts host bind and auth policy while validating both', () => {
  const remote = validate_config({ id: 'desktop-a', listen: '100.64.0.1:7444', auth: 'cookie' })
  assert.equal(remote.ok, true)
  assert.equal(remote.config.auth, 'cookie')
  const bound = validate_config({ id: 'desktop-a', listen: '127.0.0.1:7444', bind_host: '[::1]' })
  assert.equal(bound.ok, true)
  assert.equal(bound.config.bind_host, '[::1]')
  const alias = validate_config({ id: 'desktop-a', x11_auth: 'none' })
  assert.equal(alias.ok, true)
  assert.equal(alias.config.auth, 'none')
  assert.equal('auth' in normalize_config({ id: 'desktop-a' }), false)
  const bad_auth = validate_config({ id: 'desktop-a', auth: 'password' })
  assert.equal(bad_auth.ok, false)
  assert.ok(bad_auth.errors.some((line) => line.includes('auth must be one of')))
  const bad_bind = validate_config({ id: 'desktop-a', bind_host: 'bad host' })
  assert.equal(bad_bind.ok, false)
  assert.ok(bad_bind.errors.some((line) => line.includes('bind_host')))
  assert.equal(validate_config({ id: 'desktop-a', listen: 'bad' }).ok, false)
})

await test('X11 bind flags parse host options and resolve config fallbacks', () => {
  const parsed = parse_x11_bind_flags(['-listen', 'tcp', '-listen-host', '127.0.0.1'])
  assert.equal(parsed.ok, true)
  assert.equal(parsed.present, true)
  assert.equal(parsed.flag, '-listen-host')
  assert.equal(parsed.host, '127.0.0.1')
  assert.equal(parsed.loopback, true)
  const ipv6 = parse_x11_bind_flags(['-tcp-host', '[::1]'])
  assert.equal(ipv6.ok, true)
  assert.equal(ipv6.host, '::1')
  assert.equal(ipv6.family, 'ipv6')
  const missing = parse_x11_bind_flags(['-bind-host'])
  assert.equal(missing.ok, false)
  assert.ok(missing.errors[0].includes('needs a host'))
  const none = parse_x11_bind_flags(['-listen', 'unix'])
  assert.equal(none.present, false)
  assert.equal(none.ok, true)
  assert.equal(resolve_x11_bind_host({}).host, X11_DEFAULT_BIND_HOST)
  assert.equal(resolve_x11_bind_host({ flags: { listenHost: '127.0.0.1' } }).loopback, true)
  assert.equal(resolve_x11_bind_host({ config: { bindHost: '100.64.0.1' } }).host, '100.64.0.1')
  assert.equal(resolve_x11_bind_host({ flags: { bindHost: 'bad host' } }).ok, false)
})

await test('X11 server config merges -listen-host and validates IPv4/IPv6 binds', () => {
  const tcp = merge_config({}, ['-listen', 'tcp', '-listen-host', '127.0.0.1'])
  assert.equal(tcp.listenHost, '127.0.0.1')
  assert.equal(x11_auth_policy({ host: tcp.listenHost }).ok, true)
  const ipv6 = merge_config({}, ['-listen-host', '[::1]'])
  assert.equal(ipv6.listenHost, '::1')
  assert.equal(merge_config({ listenHost: '100.64.0.1' }, []).listenHost, '100.64.0.1')
  let thrown = null
  try {
    merge_config({}, ['-listen-host', 'bad host'])
  } catch (error) {
    thrown = error
  }
  assert.ok(thrown instanceof Error)
  assert.ok(thrown.message.includes('-listen-host'))
})

const memory_io = () => {
  const files = new Map()
  return {
    files,
    io: {
      mkdir: async () => {},
      write: async (path, text) => {
        files.set(path, text)
      },
      chmod: async () => {},
      rename: async (from, to) => {
        files.set(to, files.get(from))
        files.delete(from)
      },
      remove: async (path) => {
        files.delete(path)
      },
      read: async (path) => {
        if (!files.has(path)) throw new Error('ENOENT')
        return files.get(path)
      },
      suffix: 'bind',
    },
  }
}

await test('mesh CLI service init accepts --bind and --auth and warns on remote binds', async () => {
  const memory = memory_io()
  const out = []
  const err = []
  const options = {
    read_env: () => undefined,
    config_path: '/cfg/dominux/mesh.json',
    config_io: memory.io,
    out: (line) => out.push(line),
    err: (line) => err.push(line),
  }
  const code = await run(
    ['service', 'init', '--id', 'desktop-a', '--bind', '100.64.0.1', '--auth', 'none'],
    {},
    options,
  )
  assert.equal(code, 0, err.join('\n'))
  assert.ok(err.some((line) => line.includes('warning') && line.includes('WireGuard')))
  const saved = JSON.parse(memory.files.get('/cfg/dominux/mesh.json'))
  assert.equal(saved.listen, '100.64.0.1:7444')
  assert.equal(saved.auth, 'none')
  assert.equal(memory.files.has('/cfg/dominux/mesh.json'), true)

  const bad_bind = await run(['service', 'init', '--id', 'x', '--bind', '999.1.1.1', '--force'], {}, options)
  assert.equal(bad_bind, 1)
  assert.ok(err.some((line) => line.includes('invalid bind host')))
  const bad_auth = await run(['service', 'init', '--id', 'x', '--auth', 'password', '--force'], {}, options)
  assert.equal(bad_auth, 1)
  assert.ok(err.some((line) => line.includes('auth must be one of')))
})

await test('mesh config auth policy reaches X connections as cookie or disabled auth', async () => {
  const requests = []
  const x_connect = async (request) => {
    requests.push(request)
    return { send: async () => 1, roundtrip: async () => new Uint8Array(32), close: async () => {} }
  }
  const cookie = await prepare_x_adapters({
    ctx: {},
    options: { env: { DISPLAY: ':5' }, x_connect, x_roles: ['source'] },
    config: { displays: [':5'], auth: 'cookie' },
    manager_options: {},
  })
  assert.ok(!(cookie instanceof Error), cookie?.message)
  assert.equal(requests[0].require_auth, true)
  assert.equal(requests[0].auth, undefined)
  await cookie.x.close()
  const none = await prepare_x_adapters({
    ctx: {},
    options: { env: { DISPLAY: ':5' }, x_connect, x_roles: ['source'] },
    config: { displays: [':5'], auth: 'none' },
    manager_options: {},
  })
  assert.ok(!(none instanceof Error), none?.message)
  assert.equal(requests[1].auth, false)
  assert.equal(requests[1].require_auth, undefined)
  await none.x.close()
})

const the_error = (error) => error

await test('mesh listeners bind loopback through rt:net and report bind errors as values', async () => {
  const listener = await tcp.listen({ host: '127.0.0.1', port: 0, backlog: 8 }).catch(the_error)
  assert.ok(!(listener instanceof Error), listener?.message)
  assert.equal(listener.host, '127.0.0.1')
  assert.ok(listener.port > 0)
  const client = await tcp.connect({ host: '127.0.0.1', port: listener.port, timeout: 1000 }).catch(the_error)
  assert.ok(!(client instanceof Error), client?.message)
  const server = await listener.accept({ timeout: 1000 }).catch(the_error)
  assert.ok(!(server instanceof Error), server?.message)
  assert.ok(server !== null && server !== undefined)
  const peer = await server.peerAddress().catch(the_error)
  assert.equal(peer.host, '127.0.0.1')
  assert.ok(peer.port > 0)
  await server.close()
  await client.close()
  await listener.close()
  assert.equal(listener.closed, true)

  const invalid_host = await tcp.listen({ host: 'not a host', port: 0 }).catch(the_error)
  assert.ok(invalid_host instanceof Error)
  const invalid_port = await tcp.listen({ host: '127.0.0.1', port: 70000 }).catch(the_error)
  assert.ok(invalid_port instanceof Error)

  const path = `/tmp/dominux-mesh-bind-${Date.now()}-${Math.floor(Math.random() * 1000)}.sock`
  const unix_listener = await unix.listen({ path }, { mode: 0o600, backlog: 8 }).catch(the_error)
  assert.ok(!(unix_listener instanceof Error), unix_listener?.message)
  const unix_client = await unix.connect({ path }).catch(the_error)
  assert.ok(!(unix_client instanceof Error), unix_client?.message)
  const unix_server = await unix_listener.accept({ timeout: 1000 }).catch(the_error)
  assert.ok(!(unix_server instanceof Error), unix_server?.message)
  assert.equal(await unix_server.peerAddress(), null)
  await unix_server.close()
  await unix_client.close()
  await unix_listener.close()
  await remove(path)
})

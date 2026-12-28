import { assert, test } from 'test:runner'
import {
  decode_token,
  DEFAULT_DISPLAYS,
  DEFAULT_FPS,
  DEFAULT_LISTEN,
  DEFAULT_MAX_FRAME_BYTES,
  DEFAULT_SHARE,
  encode_token,
  is_loopback,
  load_config,
  mesh_config_path,
  normalize_config,
  parse_config,
  parse_host_port,
  save_config,
  serialize_config,
  TOKEN_BYTES,
  validate_config,
} from '../src/mesh/config.js'

const token_bytes = Uint8Array.from({ length: TOKEN_BYTES }, (_, index) => index)
const token = encode_token(token_bytes)

const config = (overrides = {}) => ({
  id: 'desktop-a',
  displays: [':1'],
  listen: '127.0.0.1:7444',
  peers: {
    laptop: {
      address: '100.64.0.3:7444',
      token,
      allow_clipboard: true,
      allow_input: true,
    },
  },
  share: { mode: 'manual', include_override_redirect: true },
  fps: 20,
  max_frame_bytes: 16777216,
  mdns: false,
  ...overrides,
})

await test('defaults are loopback, manual share, 20 fps and 16 MiB frames', () => {
  const result = validate_config({ id: 'desktop-a' })
  assert.ok(result.ok)
  assert.equal(result.config.id, 'desktop-a')
  assert.deepEqual(result.config.displays, [...DEFAULT_DISPLAYS])
  assert.equal(result.config.listen, DEFAULT_LISTEN)
  assert.equal(is_loopback(result.config.listen), true)
  assert.deepEqual(result.config.share, { ...DEFAULT_SHARE })
  assert.equal(result.config.fps, DEFAULT_FPS)
  assert.equal(result.config.max_frame_bytes, DEFAULT_MAX_FRAME_BYTES)
  assert.deepEqual(result.config.peers, {})
  assert.equal(result.config.mdns, false)
})

await test('a full config validates, normalizes peers and decodes its token', () => {
  const result = validate_config(config())
  assert.ok(result.ok)
  const peer = result.config.peers.laptop
  assert.equal(peer.address, '100.64.0.3:7444')
  assert.equal(peer.token, token)
  assert.equal(peer.allow_clipboard, true)
  assert.equal(peer.allow_input, true)
  const decoded = decode_token(peer.token)
  assert.ok(decoded.ok)
  assert.deepEqual([...decoded.bytes], [...token_bytes])
  const normalized = normalize_config({
    id: ' x ',
    displays: [':1', ':1'],
    peers: { b: { address: 'h:1', token }, a: { address: 'h:2', token } },
  })
  assert.equal(normalized.id, 'x')
  assert.deepEqual(normalized.displays, [':1'])
  assert.deepEqual(Object.keys(normalized.peers), ['a', 'b'])
  assert.equal(normalized.peers.a.allow_clipboard, false)
  assert.equal(normalized.peers.a.allow_input, false)
})

await test('host:port parsing handles IPv4, hostnames and bracketed IPv6', () => {
  assert.deepEqual(parse_host_port('127.0.0.1:7444'), { host: '127.0.0.1', port: 7444, text: '127.0.0.1:7444' })
  assert.deepEqual(parse_host_port(' localhost:80 '), { host: 'localhost', port: 80, text: 'localhost:80' })
  assert.deepEqual(parse_host_port('[::1]:7444'), { host: '::1', port: 7444, text: '[::1]:7444' })
  assert.equal(parse_host_port('0.0.0.0:0'), null)
  assert.equal(parse_host_port('host:70000'), null)
  assert.equal(parse_host_port('host'), null)
  assert.equal(parse_host_port(':7444'), null)
  assert.equal(parse_host_port('::1:7444'), null)
  assert.equal(parse_host_port('[::1]7444'), null)
  assert.equal(parse_host_port('bad host:7444'), null)
  assert.equal(parse_host_port(null), null)
})

await test('loopback detection distinguishes localhost from wildcard binds', () => {
  assert.equal(is_loopback('127.0.0.1:7444'), true)
  assert.equal(is_loopback('127.5.6.7:7444'), true)
  assert.equal(is_loopback('localhost:7444'), true)
  assert.equal(is_loopback('[::1]:7444'), true)
  assert.equal(is_loopback('0.0.0.0:7444'), false)
  assert.equal(is_loopback('[::]:7444'), false)
  assert.equal(is_loopback('100.64.0.1:7444'), false)
  assert.equal(is_loopback('nope'), false)
})

await test('id, displays, listen and share validation collects errors', () => {
  const bad = validate_config({
    id: 'bad id',
    displays: [':1', ':1', 'one'],
    listen: '0.0.0.0:0',
    share: { mode: 'auto', include_override_redirect: 'yes' },
    fps: 0,
    max_frame_bytes: 0,
    mdns: 'no',
  })
  assert.equal(bad.ok, false)
  for (
    const needle of [
      'id must be',
      'displays repeats :1',
      'displays[2]',
      'listen must be',
      'share.mode',
      'share.include_override_redirect',
      'fps must be',
      'max_frame_bytes',
      'mdns must be',
    ]
  ) {
    assert.ok(bad.errors.some((error) => error.includes(needle)), `${needle} error present`)
  }
  assert.equal(validate_config({ id: 'ok', displays: [] }).ok, false)
  assert.equal(validate_config({ id: 'ok', fps: 121 }).ok, false)
  assert.equal(validate_config({ id: 'ok', max_frame_bytes: 16777217 }).ok, false)
  assert.equal(validate_config(null).ok, false)
})

await test('peer validation rejects bad names, addresses, tokens and flag types', () => {
  const bad = validate_config(config({
    peers: {
      'bad name': { address: 'nope', token: 'short', allow_clipboard: 'yes', allow_input: 1 },
      missing: {},
      badtoken: { address: 'host:1', token: encode_token(new Uint8Array(31)) },
    },
  }))
  assert.equal(bad.ok, false)
  assert.ok(bad.errors.some((error) => error.includes('peer name')))
  assert.ok(bad.errors.some((error) => error.includes('address must be')))
  assert.ok(bad.errors.some((error) => error.includes('token must')))
  assert.ok(bad.errors.some((error) => error.includes('allow_clipboard')))
  assert.ok(bad.errors.some((error) => error.includes('allow_input')))
  assert.ok(bad.errors.some((error) => error.includes('32 bytes')))
  assert.equal(validate_config(config({ peers: 'nope' })).ok, false)
  assert.equal(decode_token('not base64').ok, false)
  assert.equal(decode_token(encode_token(new Uint8Array(33))).ok, false)
})

await test('parse, serialize and load config use injectable IO', async () => {
  const serialized = serialize_config(config())
  assert.ok(serialized.ok)
  assert.ok(serialized.text.endsWith('\n'))
  const parsed = parse_config(serialized.text)
  assert.ok(parsed.ok)
  assert.deepEqual(parsed.config, serialized.config)
  assert.equal(parse_config('{bad').ok, false)
  assert.equal(parse_config('{}').ok, false)
  assert.equal(parse_config(5).ok, false)
  assert.equal(serialize_config({ id: 'bad id' }).ok, false)
  const loaded = await load_config({ path: '/tmp/mesh.json', io: { read: async () => serialized.text } })
  assert.ok(loaded.ok)
  assert.equal(loaded.config.id, 'desktop-a')
  const failed = await load_config({
    path: '/tmp/mesh.json',
    io: {
      read: async () => {
        throw new Error('ENOENT')
      },
    },
  })
  assert.equal(failed.ok, false)
  assert.ok(failed.errors[0].includes('cannot read /tmp/mesh.json'))
  const env = (key) => ({ HOME: '/home/me', XDG_CONFIG_HOME: '/cfg' }[key])
  assert.equal(mesh_config_path(env), '/cfg/dominux/mesh.json')
  assert.equal(mesh_config_path(() => undefined), '//.config/dominux/mesh.json')
})

const memory_io = () => {
  const files = new Map()
  const calls = []
  return {
    files,
    calls,
    io: {
      mkdir: async (path) => {
        calls.push(['mkdir', path])
      },
      write: async (path, text) => {
        calls.push(['write', path])
        files.set(path, text)
      },
      chmod: async (path, mode) => {
        calls.push(['chmod', path, mode])
      },
      rename: async (from, to) => {
        calls.push(['rename', from, to])
        files.set(to, files.get(from))
        files.delete(from)
      },
      remove: async (path) => {
        calls.push(['remove', path])
        files.delete(path)
      },
      suffix: 'save',
    },
  }
}

await test('save_config writes atomically with mode 0600 and cleans up on failure', async () => {
  const memory = memory_io()
  const saved = await save_config(config(), { path: '/cfg/dominux/mesh.json', io: memory.io })
  assert.ok(saved.ok)
  assert.deepEqual(memory.calls.map((call) => call[0]), ['mkdir', 'write', 'chmod', 'rename'])
  assert.equal(memory.calls[2][2], 0o600)
  assert.equal(memory.files.size, 1)
  const failing = memory_io()
  failing.files.set('/cfg/dominux/mesh.json', 'old')
  const failed = await save_config(config(), {
    path: '/cfg/dominux/mesh.json',
    io: {
      ...failing.io,
      rename: async () => {
        throw new Error('EXDEV')
      },
    },
  })
  assert.equal(failed.ok, false)
  assert.equal(failing.files.get('/cfg/dominux/mesh.json'), 'old')
  assert.equal([...failing.files.keys()].some((path) => path.includes('.tmp-')), false)
  const invalid = memory_io()
  const rejected = await save_config({ id: '' }, { path: '/cfg/mesh.json', io: invalid.io })
  assert.equal(rejected.ok, false)
  assert.equal(invalid.calls.length, 0)
})

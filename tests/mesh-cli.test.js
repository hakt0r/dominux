import { assert, test } from 'test:runner'
import { mkdir, readFile, remove, stat, writeFile } from 'rt:io'
import { run } from '../tools/cli/mesh.js'
import { COMMAND_HELP, help_for } from '../tools/cli/help.js'
import { encode_token, validate_config } from '../src/mesh/config.js'

let counter = 0
const roots = []
const TOKEN = encode_token(Uint8Array.from({ length: 32 }, (_, index) => index + 1))

const temp_root = async () => {
  const root = `/tmp/dm-mesh-cli-${Date.now()}-${counter++}`
  await mkdir(root)
  roots.push(root)
  return root
}

const cleanup_roots = async () => {
  for (const root of roots.splice(0)) await remove(root, { recursive: true }).catch(() => {})
}

const invoke = async (argv, flags = {}, options = {}) => {
  const out = []
  const err = []
  const code = await run(argv, flags, {
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    ...options,
  })
  return { code, out, err }
}

const fake_request = (requests) => async (request) => {
  requests.push(request)
  if (request.op === 'status') {
    return {
      id: request.id,
      ok: true,
      node: 'desktop-a',
      listen: '127.0.0.1:7444',
      bound: true,
      sessions: 1,
      ready_peers: ['laptop'],
      shares: 1,
      views: 0,
    }
  }
  if (request.op === 'list') {
    return {
      id: request.id,
      ok: true,
      node: 'desktop-a',
      windows: [{ window: 'desktop-a/1/0x400001', title: 'Term', shared: true, share_peers: ['laptop'] }],
      shares: [{ window: 'desktop-a/1/0x400001', peers: ['laptop'] }],
      peers: [{ id: 'laptop', connected: true, phase: 'ready', address: '100.64.0.3:7444', role: 'client' }],
      views: [{ window: 'desktop-a/1/0x400001', peer: 'laptop' }],
    }
  }
  if (request.op === 'share') return { id: request.id, ok: true, window: request.window, peers: request.peers ?? null }
  if (request.op === 'unshare') return { id: request.id, ok: true, window: request.window }
  if (request.op === 'open') return { id: request.id, ok: true, window: request.window, peer: request.peer }
  if (request.op === 'move') {
    return { id: request.id, ok: true, window: request.window, from: 'desktop-a', to: request.to }
  }
  return { id: request.id, ok: false, error: 'unknown op' }
}

await test('status and list print human lines and --json over the control request', async () => {
  const requests = []
  const request = fake_request(requests)
  const status = await invoke(['status'], {}, { request })
  assert.equal(status.code, 0)
  assert.ok(status.out[0].includes('mesh desktop-a'))
  assert.ok(status.out[0].includes('listen=127.0.0.1:7444'))
  assert.ok(status.out[0].includes('peers=laptop'))
  assert.deepEqual(requests[0], { id: 1, op: 'status' })

  const json_status = await invoke(['status', '--json'], {}, { request })
  assert.equal(json_status.code, 0)
  assert.equal(JSON.parse(json_status.out[0]).node, 'desktop-a')

  const list = await invoke(['list'], {}, { request })
  assert.equal(list.code, 0)
  assert.ok(list.out.some((line) => line.startsWith('window desktop-a/1/0x400001 shared:laptop')))
  assert.ok(list.out.some((line) => line.startsWith('share  desktop-a/1/0x400001 peers=laptop')))
  assert.ok(list.out.some((line) => line.startsWith('peer laptop')))
  assert.ok(list.out.some((line) => line.startsWith('view   desktop-a/1/0x400001 -> laptop')))
  const json_list = await invoke(['list', '--json'], {}, { request })
  assert.equal(JSON.parse(json_list.out[0]).windows.length, 1)
})

await test('share, unshare, open and move parse positional arguments and flags', async () => {
  const requests = []
  const request = fake_request(requests)
  const shared = await invoke(['share', '0x400001', '--peers', 'laptop,tablet'], {}, { request })
  assert.equal(shared.code, 0)
  assert.deepEqual(requests[0], { id: 1, op: 'share', window: '0x400001', peers: ['laptop', 'tablet'] })
  assert.equal(shared.out[0], 'shared 0x400001 peers=laptop,tablet')

  const all = await invoke(['share', '0x400001'], {}, { request })
  assert.equal(all.code, 0)
  assert.equal(Object.hasOwn(requests[1], 'peers'), false)
  assert.equal(all.out[0], 'shared 0x400001 peers=all')

  const unshared = await invoke(['unshare', '0x400001'], {}, { request })
  assert.equal(unshared.code, 0)
  assert.equal(requests[2].op, 'unshare')
  assert.equal(unshared.out[0], 'unshared 0x400001')

  const opened = await invoke(['open', 'desktop-a/1/0x400001', '--peer', 'laptop'], {}, { request })
  assert.equal(opened.code, 0)
  assert.deepEqual(requests[3], { id: 1, op: 'open', peer: 'laptop', window: 'desktop-a/1/0x400001' })
  assert.equal(opened.out[0], 'opened desktop-a/1/0x400001 from laptop')

  const moved = await invoke(['move', 'desktop-a/1/0x400001', '--to', 'tablet'], {}, { request })
  assert.equal(moved.code, 0)
  assert.deepEqual(requests[4], { id: 1, op: 'move', window: 'desktop-a/1/0x400001', to: 'tablet' })
  assert.equal(moved.out[0], 'moved desktop-a/1/0x400001 desktop-a -> tablet')

  const json_open = await invoke(['open', 'desktop-a/1/0x400001', '--peer', 'laptop', '--json'], {}, { request })
  assert.equal(JSON.parse(json_open.out[0]).peer, 'laptop')
})

await test('missing arguments, unknown verbs, help and control failures return clear exit codes', async () => {
  const requests = []
  const request = fake_request(requests)
  const no_window = await invoke(['share'], {}, { request })
  assert.equal(no_window.code, 2)
  assert.ok(no_window.err[0].includes('needs a window'))
  assert.equal((await invoke(['unshare'], {}, { request })).code, 2)
  assert.equal((await invoke(['open', 'desktop-a/1/0x400001'], {}, { request })).code, 2)
  assert.equal((await invoke(['move', 'desktop-a/1/0x400001'], {}, { request })).code, 2)
  assert.equal(requests.length, 0)
  const unknown = await invoke(['wat'], {}, { request })
  assert.equal(unknown.code, 2)
  assert.ok(unknown.err[0].includes('unknown mesh verb'))

  const help = await invoke(['--help'], {}, { request })
  assert.equal(help.code, 0)
  assert.ok(help.out[0].includes('dominux mesh status'))
  assert.ok(COMMAND_HELP.mesh.includes('dominux mesh'))
  assert.ok(help_for('mesh').includes('--radius') === false)
  assert.ok(help_for('mesh').includes('service [status|init|show]'))

  const offline = await invoke(['status'], {}, {
    request: async () => {
      throw new Error('ENOENT')
    },
  })
  assert.equal(offline.code, 1)
  assert.ok(offline.err[0].includes('mesh control unavailable'))
  assert.ok(offline.err[0].includes('ENOENT'))
  const rejected = await invoke(['share', '0x400001'], {}, {
    request: async () => ({ id: 1, ok: false, error: 'window not found' }),
  })
  assert.equal(rejected.code, 1)
  assert.ok(rejected.err[0].includes('window not found'))
})

await test('service status reports config, control path and running state', async () => {
  const root = await temp_root()
  const config_path = `${root}/config/dominux/mesh.json`
  const config = validate_config({
    id: 'desktop-a',
    listen: '127.0.0.1:7444',
    peers: { laptop: { address: '127.0.0.1:7444', token: TOKEN } },
  })
  assert.ok(config.ok)
  await mkdir(`${root}/config/dominux`)
  await writeFile(config_path, `${JSON.stringify(config.config)}\n`)
  const read_env = (key) => (key === 'XDG_RUNTIME_DIR' ? `${root}/run` : undefined)
  const option_paths = { read_env, config_path, control_path: `${root}/run/dominux/mesh/control` }

  const requests = []
  const running = await invoke(['service'], {}, { ...option_paths, request: fake_request(requests) })
  assert.equal(running.code, 0)
  assert.ok(running.out.some((line) => line.includes('config:')))
  assert.ok(running.out.some((line) => line.includes('control:')))
  assert.ok(running.out.includes('running: yes'))
  assert.ok(running.out.some((line) => line.includes('id: desktop-a')))

  const stopped = await invoke(['service', 'status'], {}, {
    ...option_paths,
    request: async () => {
      throw new Error('missing')
    },
  })
  assert.equal(stopped.code, 0)
  assert.ok(stopped.out.includes('running: no'))
  const json = await invoke(['service', 'status', '--json'], {}, {
    ...option_paths,
    request: async () => {
      throw new Error('missing')
    },
  })
  const info = JSON.parse(json.out[0])
  assert.equal(info.running, false)
  assert.equal(info.config.id, 'desktop-a')
  assert.equal(info.config.peers.laptop.token, '<redacted>')
  await cleanup_roots()
})

await test('service init writes a 0600 config, refuses overwrite without --force and show redacts tokens', async () => {
  const root = await temp_root()
  const config_path = `${root}/config/dominux/mesh.json`
  const read_env = () => undefined
  const base = { read_env, config_path }
  const init = await invoke(['service', 'init', '--id', 'desktop-a'], {}, base)
  assert.equal(init.code, 0, init.err.join('\n'))
  const saved = await stat(config_path)
  assert.equal(saved.mode & 0o777, 0o600)
  const written = JSON.parse(await readFile(config_path, { encoding: 'utf8' }))
  assert.equal(written.id, 'desktop-a')
  assert.equal(written.listen, '127.0.0.1:7444')
  assert.deepEqual(written.peers, {})

  const again = await invoke(['service', 'init', '--id', 'other'], {}, base)
  assert.equal(again.code, 1)
  assert.ok(again.err[0].includes('already exists'))
  const forced = await invoke(
    ['service', 'init', '--id', 'desktop-a', '--listen', '127.0.0.1:7555', '--force'],
    {},
    base,
  )
  assert.equal(forced.code, 0, forced.err.join('\n'))
  assert.equal(JSON.parse(await readFile(config_path, { encoding: 'utf8' })).listen, '127.0.0.1:7555')

  const missing_id = await invoke(['service', 'init'], {}, base)
  assert.equal(missing_id.code, 2)
  const bad_unknown = await invoke(['service', 'wat'], {}, base)
  assert.equal(bad_unknown.code, 2)

  const config = validate_config({ id: 'desktop-a', peers: { laptop: { address: '127.0.0.1:7444', token: TOKEN } } })
  assert.ok(config.ok)
  await writeFile(config_path, `${JSON.stringify(config.config)}\n`)
  const shown = await invoke(['service', 'show', '--json'], {}, base)
  assert.equal(shown.code, 0)
  const parsed = JSON.parse(shown.out[0])
  assert.equal(parsed.peers.laptop.token, '<redacted>')
  assert.equal(parsed.id, 'desktop-a')
  const raw = JSON.parse(await readFile(config_path, { encoding: 'utf8' }))
  assert.equal(raw.peers.laptop.token, TOKEN)
  await cleanup_roots()
})

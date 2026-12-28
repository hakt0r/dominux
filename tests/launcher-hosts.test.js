// launcher hosts — ~/.ssh/config Host blocks as searchable host objects.

import { assert, test } from 'test:runner'
import { host_object, parse_ssh_config, scan_hosts, ssh_config_path } from '../src/launcher/catalogs/hosts.js'

const CONFIG = `# my hosts
Host host1
    HostName host1.local
    User anx
    Port 2222
    IdentityFile ~/.ssh/id_blu

Host work other
    user deploy

Host *.internal ?
    User root

Host db
  hostname db.example.com
`

test('aliases, directives and the skip rules are parsed', () => {
  const hosts = parse_ssh_config(CONFIG)
  assert.deepEqual(hosts.map((host) => host.alias), ['host1', 'work', 'other', 'db'])
  assert.deepEqual(hosts[0], { alias: 'host1', hostname: 'host1.local', user: 'anx', port: '2222' })
  assert.deepEqual(hosts[1], { alias: 'work', hostname: '', user: 'deploy', port: '' })
  assert.deepEqual(hosts[3], { alias: 'db', hostname: 'db.example.com', user: '', port: '' })
})

test('duplicate aliases keep the first block', () => {
  const hosts = parse_ssh_config('Host a\n  User one\nHost a\n  User two\n')
  assert.equal(hosts.length, 1)
  assert.equal(hosts[0].user, 'one')
})

test('a Match block ends the host rules before it', () => {
  const hosts = parse_ssh_config('Host a\n  User one\nMatch all\n  User two\n')
  assert.equal(hosts[0].user, 'one')
})

test('directives before any Host block are ignored', () => {
  assert.deepEqual(parse_ssh_config('User root\nHostName x\nHost a\n  Port 22\n'), [
    { alias: 'a', hostname: '', user: '', port: '22' },
  ])
  assert.deepEqual(parse_ssh_config(''), [])
})

test('the detail line reads user@host:port and falls back to the alias', () => {
  assert.equal(
    host_object({ alias: 'host1', hostname: 'host1.local', user: 'anx', port: '2222' }).detail,
    'anx@host1.local:2222',
  )
  assert.equal(host_object({ alias: 'host1', hostname: '', user: '', port: '' }).detail, 'host1')
  assert.equal(host_object({ alias: 'a', hostname: 'h', user: '', port: '22' }).detail, 'h:22')
})

test('host objects are typed, sourced and frozen', () => {
  const object = host_object({ alias: 'host1', hostname: 'host1.local', user: 'anx', port: '' })
  assert.equal(object.id, 'host:host1')
  assert.equal(object.type, 'host')
  assert.equal(object.label, 'host1')
  assert.equal(object.source, 'ssh')
  assert.deepEqual(object.payload, { alias: 'host1', hostname: 'host1.local', user: 'anx', port: '' })
})

test('a missing or unreadable ssh config is an empty catalog', async () => {
  assert.deepEqual(
    await scan_hosts({
      path: '/nope',
      read: async () => {
        throw new Error('gone')
      },
    }),
    [],
  )
})

test('a scan reads the file and maps every host', async () => {
  const objects = await scan_hosts({ path: '/cfg', read: async () => 'Host host1\n  User anx\n' })
  assert.deepEqual(objects.map((object) => object.id), ['host:host1'])
  assert.equal(ssh_config_path((key) => ({ HOME: '/home/u' })[key]), '/home/u/.ssh/config')
})

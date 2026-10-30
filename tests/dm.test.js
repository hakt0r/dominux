// dm — the display-manager unit, saved state and /etc/passwd parsing.

import { test, assert } from 'test:runner'
import { human_users, parse_passwd } from '../tools/dm/users.js'
import { DM_UNIT, KNOWN_DMS, render_dm_unit, render_state } from '../tools/dm/manager.js'

const PASSWD = [
  'root:x:0:0:root:/root:/bin/bash',
  'alice:x:1000:1000:Alice:/home/alice:/bin/bash',
  'gdm:x:120:120:Gnome Display Manager:/var/lib/gdm:/usr/sbin/nologin',
  'svc:x:1001:1001:Service:/srv:/bin/false',
  'mallory:x:1002:1002:Mallory:/home/mallory:',
  '',
].join('\n')

await test('parse_passwd reads the seven fields it needs', () => {
  const users = parse_passwd(PASSWD)
  assert.equal(users.find((user) => user.name === 'alice').uid, 1000)
  assert.equal(users.find((user) => user.name === 'alice').home, '/home/alice')
  assert.equal(users.find((user) => user.name === 'alice').shell, '/bin/bash')
})

await test('human_users excludes root, system accounts and nologin shells', () => {
  const names = human_users(PASSWD).map((user) => user.name)
  assert.deepEqual(names, ['alice'])
})

await test('the display-manager unit runs the greeter on tty1', () => {
  const unit = render_dm_unit('/opt/dominux/current')
  assert.ok(unit.includes(`ExecStart=/opt/dominux/current/bin/dominux dm greeter`))
  assert.ok(unit.includes('TTYPath=/dev/tty1'))
  assert.ok(unit.includes('StandardInput=tty'))
  assert.ok(unit.includes('WantedBy=graphical.target'))
  assert.ok(unit.includes('Conflicts=getty@tty1.service'))
})

await test('the saved state round-trips the previous manager', () => {
  const text = render_state({ previous: 'sddm.service', previousEnabled: true, defaultTarget: 'graphical.target' })
  const parsed = JSON.parse(text)
  assert.equal(parsed.previous, 'sddm.service')
  assert.equal(parsed.previousEnabled, true)
  assert.equal(parsed.defaultTarget, 'graphical.target')
  assert.ok(text.endsWith('\n'))
})

await test('the unit name and the common manager list are stable', () => {
  assert.equal(DM_UNIT, 'dominux-dm.service')
  for (const name of ['gdm.service', 'sddm.service', 'lightdm.service', 'greetd.service']) {
    assert.ok(KNOWN_DMS.includes(name), `${name} is recognised`)
  }
})

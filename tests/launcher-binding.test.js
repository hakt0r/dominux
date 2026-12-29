// launcher binding — the bundled launcher writes its resident control file
// directly from i3 (no cold CLI start) and falls back to the launcher itself
// when no fresh heartbeat says the daemon is running.
import { assert, test } from 'test:runner'
import { i3_config } from '../tools/session/i3.js'

const binding_line = (config) => config.split('\n').find((line) => line.startsWith('bindsym $mod+d '))

await test('the bundled launcher binding prefers the resident control file', () => {
  const line = binding_line(i3_config({ launcher: '/home/u/.local/bin/dominux launcher' }))
  assert.ok(line.startsWith("bindsym $mod+d exec sh -c '"))
  assert.ok(line.includes('dominux/launcher-X'))
  assert.ok(line.includes('$p.beat'))
  assert.ok(line.includes('-lt 8000'))
  assert.ok(line.includes('exec /home/u/.local/bin/dominux launcher toggle'))
  const source = binding_line(i3_config({ launcher: 'jsrex run /share/dominux/tools/dominux.js launcher' }))
  assert.ok(source.includes('exec jsrex run /share/dominux/tools/dominux.js launcher toggle'))
  const quoted = binding_line(i3_config({ launcher: `'/a b/dominux' launcher` }))
  assert.ok(quoted.includes("exec '/a b/dominux' launcher toggle"))
})

await test('external and custom launchers keep their binding untouched', () => {
  assert.ok(i3_config({ launcher: 'rofi -show drun' }).includes('bindsym $mod+d exec rofi -show drun'))
  assert.ok(i3_config().includes('bindsym $mod+d exec dmenu_run'))
})

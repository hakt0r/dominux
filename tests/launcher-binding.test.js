// launcher binding — the i3 $mod+d binding uses the explicit toggle verb so
// the resident launcher answers without touching the interactive path.
import { assert, test } from 'test:runner'
import { i3_config } from '../tools/session/i3.js'

await test('the bundled launcher binding sends an explicit toggle', () => {
  const config = i3_config({ launcher: '/home/u/.local/bin/dominux launcher' })
  assert.ok(config.includes('bindsym $mod+d exec /home/u/.local/bin/dominux launcher toggle'))
  const source = i3_config({ launcher: 'jsrex run /share/dominux/tools/dominux.js launcher' })
  assert.ok(source.includes('bindsym $mod+d exec jsrex run /share/dominux/tools/dominux.js launcher toggle'))
  const quoted = i3_config({ launcher: `'/a b/dominux' launcher` })
  assert.ok(quoted.includes(`bindsym $mod+d exec '/a b/dominux' launcher toggle`))
})

await test('external and custom launchers keep their binding untouched', () => {
  assert.ok(i3_config({ launcher: 'rofi -show drun' }).includes('bindsym $mod+d exec rofi -show drun'))
  assert.ok(i3_config().includes('bindsym $mod+d exec dmenu_run'))
})

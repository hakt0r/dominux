// native PipeWire bridge — snapshot precision, software mute and optimistic
// device profile/port state contract.

import { assert, test } from 'test:runner'
import { readFile } from 'rt:io'

const source = (file) => readFile(new URL(file, import.meta.url).pathname, { encoding: 'utf8' })

test('native PipeWire snapshots keep three decimal volume digits and fold software mute', async () => {
  const json = await source('../native/pw_json.c')
  assert.ok(json.includes('%u.%03u'), 'milli units are printed with three fraction digits')
  assert.ok(!json.includes('%u.%04u'), 'the 4-digit fraction zero-padded the fraction')
  assert.ok(json.includes('node->mute || node->soft_mute'), 'software mute is folded into the mute flag')
  const params = await source('../native/pw_params.c')
  assert.ok(params.includes('SPA_PROP_softMute'), 'the snapshot reads softMute')
})

test('native PipeWire actions write software mute and patch device profile and port state', async () => {
  const action = await source('../native/pw_action.c')
  assert.ok(action.includes('SPA_PROP_softMute'), 'set_mute writes softMute alongside mute')
  assert.ok(action.includes('patch_profile(self, device, action->arg)'), 'a profile switch updates the snapshot')
  assert.ok(
    action.includes('patch_port(self, device, action->direction, action->arg)'),
    'a port switch updates the active route',
  )
})

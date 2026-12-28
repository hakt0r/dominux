// nested — the -nested flag selects the host-X11 backend and no DRM is opened.

import { assert, test } from 'test:runner'
import { defaults, merge_config } from '../src/config.js'

await test('nested is off by default and enabled by -nested', () => {
  assert.equal(defaults().nested, false, 'default config is not nested')
  assert.equal(merge_config({}, ['-nested']).nested, true, '-nested selects the nested backend')
})

await test('the JSON config can request nested mode without a flag', () => {
  const merged = merge_config({ nested: true }, [':50', '-noauth'])
  assert.equal(merged.nested, true, 'config key survives the CLI merge')
  assert.equal(merged.display, 50, 'the display argument still parses')
  assert.equal(merged.extraArgs, undefined, '-nested is not an extra argument')
})

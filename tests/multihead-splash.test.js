// multihead-splash — the splash frame is sized to the primary head, not the
// whole virtual root, so a wide multi-head layout does not upload a huge frame.

import { test, assert } from 'test:runner'
import { create_splash } from '../src/server/splash.js'
import { palette_of } from '../src/bar/theme.js'

const fake_boot = (initial) => {
  let snapshot = initial
  let dismissed = false
  return {
    get dismissed() {
      return dismissed
    },
    update() {
      return snapshot
    },
    snapshot() {
      return snapshot
    },
    dismiss() {
      dismissed = true
      return true
    },
  }
}

await test('the splash is sized to the primary head, not the virtual root', () => {
  const state = {
    screen: { width: 1920, height: 400 },
    scale: { milli: 1000 },
    backend: {
      heads: [
        { id: 1, name: 'DP-1', active: true, primary: true, width: 640, height: 400 },
        { id: 2, name: 'HDMI-A-1', active: true, primary: false, width: 640, height: 400 },
        { id: 3, name: 'HDMI-A-2', active: true, primary: false, width: 640, height: 400 },
      ],
    },
  }
  const splash = create_splash({
    state,
    assets: {
      palette: palette_of({}),
      text: { title: 'dominux', tagline: 'X11  ·  DRM  ·  VULKAN' },
      display: null,
      body: null,
      log: null,
      boot: fake_boot({ progress: 0.2, label: 'display', state: 'synthetic' }),
    },
  })
  const frame = splash.frame(0)
  assert.equal(frame.width, 640, 'the splash uses the primary head width')
  assert.equal(frame.height, 400, 'the splash uses the primary head height')
  assert.equal(frame.pixels.length, 640 * 400 * 4, 'the upload is primary-head sized, not root sized')
  assert.ok(frame.width < state.screen.width, 'the virtual root is wider than the splash')
})

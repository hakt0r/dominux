// splash — layout, BGRA frame production, prompt routing and key capture.

import { assert, test } from 'test:runner'
import { create_splash, install_key_capture, parse_wordmark, splash_layout } from '../src/server/splash.js'
import { palette_of } from '../src/bar/theme.js'

const WORDMARK_HTML = `
  ctx.fillText('dominux', x, y)
  ctx.fillText('X11  ·  DRM  ·  VULKAN', x + 2, y + 30)
`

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
    set(next) {
      snapshot = next
    },
    dismiss() {
      dismissed = true
      return true
    },
  }
}

const fake_askpass = ({ message = null, masked = '' } = {}) => {
  const keys = []
  let dismissed = false
  return {
    keys,
    get active() {
      return message !== null
    },
    get message() {
      return message
    },
    get masked() {
      return masked
    },
    get dismissed() {
      return dismissed
    },
    poll() {},
    handle_key(key) {
      keys.push(key)
      return true
    },
    dismiss() {
      dismissed = true
    },
  }
}

const create_test_splash = async (options = {}) =>
  create_splash({
    assets: {
      width: 640,
      height: 400,
      scale: 1,
      palette: palette_of({}),
      text: { title: 'dominux', tagline: 'X11  ·  DRM  ·  VULKAN' },
      display: null,
      body: null,
      ...options,
    },
  })

const pixel = (frame, x, y) => [...frame.pixels.subarray((y * frame.width + x) * 4, (y * frame.width + x) * 4 + 4)]

await test('the contrib wordmark supplies the title and tagline', () => {
  assert.deepEqual(parse_wordmark(WORDMARK_HTML), { title: 'dominux', tagline: 'X11  ·  DRM  ·  VULKAN' })
  assert.deepEqual(parse_wordmark(''), { title: 'dominux', tagline: 'X11  ·  DRM  ·  VULKAN' })
})

await test('the panel is centered and the progress bar lives inside it', () => {
  const layout = splash_layout({ width: 640, height: 400, scale: 1 })
  assert.equal(layout.panel.x * 2 + layout.panel.width, 640)
  assert.equal(layout.panel.y * 2 + layout.panel.height, 400)
  assert.ok(layout.bar.x >= layout.panel.x)
  assert.ok(layout.bar.x + layout.bar.width <= layout.panel.x + layout.panel.width)
  assert.ok(layout.bar.y > layout.panel.y)
  assert.ok(layout.bar.y + layout.bar.height < layout.panel.y + layout.panel.height)
})

await test('a frame is a full-screen BGRA image with a vertical gradient', async () => {
  const boot = fake_boot({ progress: 0, label: 'display', state: 'synthetic' })
  const splash = await create_test_splash({ boot })
  const frame = splash.frame(0)
  assert.equal(frame.width, 640)
  assert.equal(frame.height, 400)
  assert.equal(frame.pixels.length, 640 * 400 * 4)
  assert.equal(pixel(frame, 0, 0)[3], 255, 'the background is opaque')
  assert.notDeepEqual(pixel(frame, 0, 0), pixel(frame, 0, 399), 'the background runs dark to navy')
})

await test('the frame is physical pixels even when a magnified view is active', async () => {
  const boot = fake_boot({ progress: 0.2, label: 'display', state: 'synthetic' })
  const state = { screen: { width: 640, height: 400 }, view: { active: true, scale: 2 }, scale: { milli: 1000 } }
  const splash = create_splash({
    state,
    assets: {
      palette: palette_of({}),
      text: { title: 'dominux', tagline: 'X11  ·  DRM  ·  VULKAN' },
      display: null,
      body: null,
      log: null,
      boot,
    },
  })
  const frame = splash.frame(0)
  assert.equal(frame.width, 640, 'the splash renders at the physical width')
  assert.equal(frame.height, 400)
})

await test('progress changes the bar and the version, an unchanged model is cached', async () => {
  const boot = fake_boot({ progress: 0.2, label: 'session', state: 'synthetic' })
  const splash = await create_test_splash({ boot })
  const layout = splash_layout({ width: 640, height: 400, scale: 1 })
  const empty = splash.frame(0)
  assert.deepEqual(
    pixel(empty, layout.bar.x + layout.bar.width - 2, layout.bar.y + 1),
    [61, 42, 42, 255],
    'the unfilled end of the track',
  )
  assert.equal(splash.frame(500), empty, 'an unchanged model reuses the frame')
  boot.set({ progress: 0.9, label: 'shell', state: 'synthetic' })
  const filled = splash.frame(1000)
  assert.notEqual(filled.version, empty.version)
  assert.deepEqual(pixel(filled, layout.bar.x + 1, layout.bar.y + 1), [238, 211, 34, 255], 'the accent fill')
})

await test('a password prompt is routed through askpass and rendered in the version', async () => {
  const boot = fake_boot({ progress: 0.5, label: 'session', state: 'synthetic' })
  const askpass = fake_askpass({ message: 'Disk password:', masked: '**' })
  const splash = await create_test_splash({ boot, askpass })
  assert.equal(splash.prompt(), 'Disk password:')
  assert.equal(splash.captures_keys(), true)
  assert.equal(splash.handle_key({ keycode: 38, pressed: true }), true)
  assert.deepEqual(askpass.keys, [{ keycode: 38, pressed: true }])
  const frame = splash.frame(0)
  assert.ok(frame.version.includes('Disk password:'), 'the prompt is part of the cache key')
})

await test('dismiss removes the layer and drops any prompt', async () => {
  const boot = fake_boot({ progress: 0.5, label: 'session', state: 'synthetic' })
  const askpass = fake_askpass({ message: 'Password:', masked: '' })
  const splash = await create_test_splash({ boot, askpass })
  assert.equal(splash.dismiss('map'), true)
  assert.equal(splash.active, false)
  assert.equal(splash.dismissed, true)
  assert.equal(splash.reason, 'map')
  assert.equal(splash.frame(2000), null)
  assert.equal(askpass.dismissed, true)
  assert.equal(boot.dismissed, true)
})

await test('key capture diverts pressed and released keys away from the client set', () => {
  const splash = {
    captures: false,
    keys: [],
    captures_keys() {
      return this.captures
    },
    handle_key(key) {
      this.keys.push(key)
      return true
    },
  }
  const state = { input: { keysDown: new Set(), keyboard: { shift: false } } }
  install_key_capture(state, splash)
  state.input.keysDown.add(38)
  assert.equal(state.input.keysDown.has(38), true)
  assert.equal(splash.keys.length, 0, 'keys pass through before the prompt')
  splash.captures = true
  state.input.keysDown.delete(38)
  assert.equal(state.input.keysDown.has(38), false)
  assert.deepEqual(splash.keys, [
    { keycode: 38, pressed: false, shift: false, state: 0, keyval: 0x61, text: '' },
  ])
  state.input.keysDown.add(38)
  assert.equal(state.input.keysDown.has(38), false, 'the client set never sees a captured key')
  assert.deepEqual(splash.keys[1], {
    keycode: 38,
    pressed: true,
    shift: false,
    state: 0,
    keyval: 0x61,
    text: 'a',
  })
})

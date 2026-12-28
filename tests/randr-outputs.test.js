// randr-outputs — multi-card enumeration, card-local id namespacing and the
// mode selection the session uses when a connector has many modes.

import { assert, test } from 'test:runner'
import { choose_driven, list_card_paths, merge_outputs, namespaced_id, open_cards } from '../src/backend/outputs.js'
import { pick_mode } from '../src/backend/drm.js'

const mode = (name, width, height, vrefresh = 60, flags = 0) => ({
  name,
  clock: Math.round((width * height * vrefresh) / 1000),
  hdisplay: width,
  vdisplay: height,
  htotal: width + 160,
  vtotal: height + 40,
  hsyncStart: width + 8,
  hsyncEnd: width + 16,
  vsyncStart: height + 1,
  vsyncEnd: height + 4,
  vrefresh,
  flags,
  type: 0,
})

const connector = (id, name, { connected = true, modes = [], crtcId = 0, possible = 0 } = {}) => ({
  id,
  type: 0,
  typeId: 1,
  name,
  connected,
  mmWidth: 300,
  mmHeight: 200,
  crtcId,
  modes,
  mode: pick_mode({ modes }),
  width: pick_mode({ modes })?.hdisplay ?? 0,
  height: pick_mode({ modes })?.vdisplay ?? 0,
  encoder: { encoderId: id + 100, crtcId, possibleCrtcs: possible },
})

const card = (index, connectors, crtcs) => ({
  index,
  path: `/dev/dri/card${index}`,
  drm: { resources: { crtcs }, connectors },
})

const card0 = card(0, [
  connector(20, 'eDP-1', { modes: [mode('1920x1080', 1920, 1080), mode('1280x720', 1280, 720)], crtcId: 10 }),
  connector(21, 'DP-1', { connected: false }),
], [10, 11])

const card1 = card(1, [
  connector(20, 'HDMI-A-1', { modes: [mode('2560x1440', 2560, 1440, 75)], possible: 0b1 }),
], [30])

await test('every connector of every card becomes one output with unique ids', () => {
  const outputs = merge_outputs([card0, card1])
  assert.equal(outputs.length, 3, 'two cards, three connectors')
  assert.equal(new Set(outputs.map((output) => output.id)).size, 3, 'output ids are unique')
  assert.equal(new Set(outputs.map((output) => output.name)).size, 3, 'names are unique')
  const hdmi = outputs.find((output) => output.name === 'HDMI-A-1')
  assert.equal(hdmi.id, namespaced_id(20, 1), 'card 1 ids are namespaced')
  assert.equal(hdmi.crtc, namespaced_id(30, 1), 'card 1 crtcs are namespaced')
  assert.equal(hdmi.drmCrtcId, 30, 'the real DRM crtc is kept for KMS')
  assert.equal(hdmi.connected, true, 'the connector reports its state')
  assert.equal(hdmi.modes.length, 1, 'every mode accompanies the output')
  assert.equal(outputs.find((output) => output.name === 'DP-1').connected, false, 'disconnected survives')
})

await test('a connector name repeated on two cards is qualified with its card', () => {
  const left = card(0, [connector(20, 'HDMI-A-1', { modes: [mode('1920x1080', 1920, 1080)] })], [10])
  const right = card(1, [connector(20, 'HDMI-A-1', { modes: [mode('1280x720', 1280, 720)] })], [30])
  const outputs = merge_outputs([left, right])
  assert.deepEqual(outputs.map((output) => output.name), ['0:HDMI-A-1', '1:HDMI-A-1'])
  assert.equal(new Set(outputs.map((output) => output.id)).size, 2)
})

await test('a connected connector without an assigned crtc gets a free one', () => {
  const outputs = merge_outputs([card0])
  const dp = outputs.find((output) => output.name === 'DP-1')
  assert.equal(dp.connected, false)
  assert.equal(dp.crtc, 0, 'a disconnected output has no crtc')
  const dp2 = connector(22, 'DP-2', { modes: [mode('1920x1080', 1920, 1080)], possible: 0b10 })
  const outputs2 = merge_outputs([card(0, [dp2], [10, 11])])
  assert.equal(outputs2[0].drmCrtcId, 11, 'the second possible crtc is used')
})

await test('the driven card prefers config.card then config.output then the first usable card', () => {
  const preferred = choose_driven([card0, card1], { card: '/dev/dri/card0' })
  assert.equal(preferred.card.index, 0)
  assert.equal(preferred.connector.name, 'eDP-1')
  const named = choose_driven([card0, card1], { output: 'HDMI-A-1' })
  assert.equal(named.card.index, 1, 'a named output may live on another card')
  assert.equal(named.connector.name, 'HDMI-A-1')
  const empty = card(5, [connector(1, 'DP-1', { connected: false })], [40])
  const fallback = choose_driven([empty, card1], { card: '/dev/dri/card5' })
  assert.equal(fallback.card.index, 1, 'a card without a usable connector is skipped')
})

await test('pick_mode ignores zero-size modes and honours PREFERRED', () => {
  const zero = mode('0x0', 0, 0)
  const preferred = { ...mode('preferred', 1280, 720, 60), type: 8 }
  const large = mode('large', 3840, 2160, 60)
  assert.equal(pick_mode({ modes: [zero, large, preferred] }), preferred, 'PREFERRED wins over area')
  assert.equal(pick_mode({ modes: [zero, large] }), large, 'zero-size modes are ignored')
})

await test('pick_mode picks the largest area, then the highest refresh', () => {
  const small = mode('small', 1280, 720, 60)
  const large60 = mode('large60', 1920, 1080, 60)
  const large144 = mode('large144', 1920, 1080, 144)
  assert.equal(pick_mode({ modes: [small, large60] }).name, 'large60')
  assert.equal(pick_mode({ modes: [large60, large144] }).name, 'large144')
  assert.equal(pick_mode({ modes: [mode('zero', 0, 0)] }), null, 'no usable mode')
})

await test('config.mode forces a mode by name or by WxH', () => {
  const modes = [mode('1920x1080', 1920, 1080, 60), mode('1280x720', 1280, 720, 60)]
  assert.equal(pick_mode({ modes }, '1280x720').name, '1280x720')
  assert.equal(pick_mode({ modes }, '1920x1080').name, '1920x1080')
  assert.equal(pick_mode({ modes }, 'no-such-mode').name, '1920x1080', 'an unknown request falls back')
})

await test('card paths are sorted and the configured card is always included', async () => {
  const read = async () => [{ name: 'card1' }, { name: 'card0' }, { name: 'renderD128' }]
  assert.deepEqual(await list_card_paths({ read }), ['/dev/dri/card0', '/dev/dri/card1'])
  assert.deepEqual(await list_card_paths({ read, preferred: '/dev/dri/card5' }), [
    '/dev/dri/card5',
    '/dev/dri/card0',
    '/dev/dri/card1',
  ])
})

await test('open_cards keeps a failed card out of the table', async () => {
  const open = async (path) => {
    if (path.endsWith('card1')) throw new Error('no master')
    return { fd: 3, card: path, resources: { crtcs: [] }, connectors: [] }
  }
  const cards = await open_cards(['/dev/dri/card0', '/dev/dri/card1'], open)
  assert.equal(cards.length, 1)
  assert.equal(cards[0].index, 0)
})

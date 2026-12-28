// tray audio levels — the peak pairs libdominux publishes from the two capture
// streams, normalised for the bar's stereo graph.

import { assert, test } from 'test:runner'
import { audio_element, normalize_levels, normalize_state } from '../src/tray/audio/state.js'

const SNAPSHOT = {
  sink: 'speaker',
  source: 'mic',
  nodes: [
    { id: 63, name: 'speaker', description: 'Speaker', class: 'Audio/Sink', volume: 0.0688, channels: 2 },
    { id: 65, name: 'mic', description: 'Mic', class: 'Audio/Source', volume: 0.729, channels: 2 },
  ],
}

test('peaks are clamped into the unit range', () => {
  assert.deepEqual(normalize_levels({ sink: [0.25, 1.5], source: [-1, 0.5] }), {
    sink: [0.25, 1],
    source: [0, 0.5],
  })
  assert.deepEqual(normalize_levels({ sink: ['loud', 2] }).sink, [0, 1])
})

test('a mono block is duplicated across both channels', () => {
  assert.deepEqual(normalize_levels({ sink: [0.4], source: [0.9] }), {
    sink: [0.4, 0.4],
    source: [0.9, 0.9],
  })
})

test('missing or malformed pairs are null, not zeroes', () => {
  assert.equal(normalize_levels(null), null)
  assert.equal(normalize_levels({}), null)
  assert.equal(normalize_levels({ sink: [], source: 'loud' }), null)
  assert.deepEqual(normalize_levels({ source: [0.2, 0.4] }), { sink: null, source: [0.2, 0.4] })
})

test('normalize_state carries the level snapshot and empty_state has none', () => {
  const state = normalize_state({ ...SNAPSHOT, levels: { sink: [0.1, 0.2], source: [0.3, 0.4] } })
  assert.deepEqual(state.levels, { sink: [0.1, 0.2], source: [0.3, 0.4] })
  assert.equal(normalize_state(SNAPSHOT).levels, null)
  assert.equal(normalize_state({}).levels, null)
})

test('the element reports the sink gauge and the channel peaks', () => {
  const state = normalize_state(SNAPSHOT)
  const element = audio_element(state, '', { sink: [0.1, 0.2], source: [0.3, 0.4] })
  assert.equal(element.text, '󰕾 41')
  assert.equal(element.level, 0.41)
  assert.deepEqual(element.levels, { sink: [0.1, 0.2], source: [0.3, 0.4] })
  assert.deepEqual(audio_element(state).levels, null)
})

test('no sink is a null level even when peaks exist', () => {
  const element = audio_element(normalize_state({}), 'pipewire unavailable', { sink: [1, 1], source: [0, 0] })
  assert.equal(element.text, '󰖁 --')
  assert.equal(element.level, null)
  assert.deepEqual(element.levels, { sink: [1, 1], source: [0, 0] })
})

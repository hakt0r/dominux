// audio native extended — fixtures, S24_32LE, resampling, surround and diagnostics.

import { assert, test } from 'test:runner'
import { mkdir, remove, writeFile } from 'rt:io'
import { resolve_path } from '../src/backend/native.js'
import { AUDIO_ALIASES, AUDIO_ENV, AUDIO_LIBRARY, DXA, open_audio_backend } from '../src/backend/audio.js'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const encoder = new TextEncoder()
const fixture_root = `/tmp/dominux-audio-ext-${Date.now()}-${Math.floor(Math.random() * 100000)}`

const write_text = (path, text) => writeFile(path, encoder.encode(text))

const make_fixture = async () => {
  await mkdir(fixture_root)
  await mkdir(`${fixture_root}/sys`)
  await mkdir(`${fixture_root}/sys/class`)
  await mkdir(`${fixture_root}/sys/class/sound`)
  for (const card of ['card0', 'card1']) {
    await mkdir(`${fixture_root}/sys/class/sound/${card}`)
  }
  await write_text(`${fixture_root}/sys/class/sound/card0/id`, 'PCH\n')
  await write_text(`${fixture_root}/sys/class/sound/card0/device`, 'pci:0000:00:1f.3\n')
  await write_text(`${fixture_root}/sys/class/sound/card0/jack`, '1\n')
  await write_text(`${fixture_root}/sys/class/sound/card0/eld`, '0\n')
  await write_text(`${fixture_root}/sys/class/sound/card1/id`, 'HDMI\n')
  await write_text(`${fixture_root}/sys/class/sound/card1/device`, 'pci:0000:01:00.0\n')
  await write_text(`${fixture_root}/sys/class/sound/card1/jack`, '0\n')
  await write_text(`${fixture_root}/sys/class/sound/card1/eld`, '1\n')
  await mkdir(`${fixture_root}/proc`)
  await mkdir(`${fixture_root}/proc/asound`)
  await write_text(
    `${fixture_root}/proc/asound/pcm`,
    [
      '00-00: Analog : playback 1 : capture 1',
      '01-03: HDMI 0 : playback 1',
      '',
    ].join('\n'),
  )
}

test('native fixture exposes stable names, HDMI profiles/ports, jack/ELD and low-latency diagnostics', async () => {
  const path = await resolve_path(AUDIO_LIBRARY, {
    env: AUDIO_ENV,
    aliases: AUDIO_ALIASES,
    dirs: ['native', 'projects/dominux/native'],
    get_env: () => null,
  })
  if (path === null) return
  await make_fixture()
  const backend = await open_audio_backend()
  assert.ok(!(backend instanceof Error), backend?.message)
  try {
    await backend.close()
    const init = await backend.init(JSON.stringify({
      sample_rate: 48000,
      latency_preset: 'pro-audio',
      pro_audio: true,
      mlock: true,
      flat_volumes: false,
      suspend_timeout_ms: 5000,
      sysfs_root: `${fixture_root}/sys`,
      proc_root: `${fixture_root}/proc`,
    }))
    if (init instanceof Error) assert.equal(init.code, DXA.NO_LIB)
    const raw = await backend.snapshot()
    assert.equal(typeof raw, 'string')
    const snapshot = JSON.parse(raw)
    assert.equal(snapshot.config.period_frames, 64)
    assert.equal(snapshot.config.periods, 2)
    assert.equal(snapshot.config.pro_audio, true)
    assert.equal(snapshot.config.mlock, true)
    assert.equal(snapshot.config.latency_preset, 'pro-audio')
    assert.equal(typeof snapshot.realtime, 'boolean')
    assert.equal(typeof snapshot.mlocked, 'boolean')
    assert.equal(snapshot.latency_us, Math.round((64 * 1_000_000) / 48000))
    assert.equal(snapshot.underruns, 0)
    assert.equal(snapshot.overflows, 0)

    const devices = snapshot.devices
    const analog = devices.find((entry) => entry.name === 'alsa_output.pci-0000_00_1f_3.0')
    assert.ok(analog !== undefined)
    assert.equal(analog.hw, 'hw:0,0')
    assert.deepEqual(analog.profiles.map((entry) => entry.name), ['off', 'analog-stereo'])
    assert.equal(analog.ports.length, 1)
    assert.equal(analog.ports[0].name, '[Out] Speaker')
    assert.equal(analog.ports[0].available, 2)
    assert.equal(analog.jack, true)
    assert.equal(analog.eld, false)

    const hdmi = devices.find((entry) => entry.name === 'alsa_output.pci-0000_01_00_0.3.hdmi-stereo')
    assert.ok(hdmi !== undefined)
    assert.equal(hdmi.hdmi, true)
    assert.deepEqual(hdmi.profiles.map((entry) => entry.name), ['off', 'analog-stereo', 'hdmi-stereo'])
    assert.deepEqual(hdmi.ports.map((entry) => entry.name), ['[Out] Speaker', '[Out] HDMI Output'])
    assert.equal(hdmi.ports[0].available, 1)
    assert.equal(hdmi.jack, false)
    assert.equal(hdmi.eld, true)

    const capture = devices.find((entry) => entry.name === 'alsa_input.pci-0000_00_1f_3.0')
    assert.ok(capture !== undefined)
    assert.equal(capture.ports[0].name, '[In] Microphone')

    const s24 = await backend.stream_new(DXA.DIRECTION_PLAYBACK, 4, 44100, 2, 256)
    assert.ok(Number.isInteger(s24) && s24 >= 1)
    const bytes = new Uint8Array(128 * 2 * 4)
    for (let frame = 0; frame < 128; frame += 1) {
      const value = Math.round(0.25 * 8388607) & 0x00ffffff
      for (let channel = 0; channel < 2; channel += 1) {
        const at = (frame * 2 + channel) * 4
        bytes[at] = value & 0xff
        bytes[at + 1] = (value >> 8) & 0xff
        bytes[at + 2] = (value >> 16) & 0xff
      }
    }
    assert.equal(await backend.stream_push(s24, bytes, 128), 128)
    assert.equal(await backend.stream_start(s24), null)
    await sleep(120)
    const mid = JSON.parse(await backend.snapshot())
    const stream = mid.streams.find((entry) => entry.id === s24)
    assert.ok(stream !== undefined)
    assert.equal(stream.format, 4)
    assert.equal(stream.rate, 44100)
    assert.ok(stream.position > 0)
    assert.ok(mid.resampled >= 1)
    assert.equal(await backend.stream_destroy(s24), null)

    const surround = await backend.stream_new(DXA.DIRECTION_PLAYBACK, DXA.FORMAT_FLOAT32LE, 48000, 6, 256)
    assert.ok(Number.isInteger(surround) && surround >= 1)
    assert.equal(await backend.stream_push(surround, new Uint8Array(64 * 6 * 4), 64), 64)
    assert.equal(await backend.stream_start(surround), null)
    await sleep(80)
    const after = JSON.parse(await backend.snapshot())
    const wide = after.streams.find((entry) => entry.id === surround)
    assert.ok(wide !== undefined)
    assert.equal(wide.channels, 6)
    assert.ok(wide.position > 0)
    assert.equal(await backend.stream_destroy(surround), null)

    assert.ok((await backend.stream_new(DXA.DIRECTION_PLAYBACK, 5, 48000, 2, 128)) instanceof Error)
    assert.equal(await backend.rescan(), null)
  } finally {
    await backend.close()
    await backend.unload()
    await remove(fixture_root, { recursive: true })
  }
})

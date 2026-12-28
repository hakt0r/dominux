import { assert, test } from 'test:runner'
import { DXBT } from '../src/backend/bt.js'
import {
  create_sbc_codec,
  decode_sbc,
  decode_sbc_frame,
  DEFAULT_SBC_CAPABILITIES,
  DEFAULT_SBC_CONFIG,
  encode_sbc,
  encode_sbc_capabilities,
  encode_sbc_codec_capability,
  encode_sbc_frame,
  frame_length,
  is_sbc_available,
  LIBSBC_NOTICE,
  load_sbc_library,
  negotiate_sbc,
  parse_sbc_capabilities,
  parse_sbc_codec_capability,
  parse_sbc_header,
  SBC_LIBRARY,
} from '../src/bt/profiles/a2dp/index.js'
import { is_hid_device } from '../src/bt/profiles/hid/index.js'
import { SDP_UUID } from '../src/bt/profiles/sdp/constants.js'

const sine_pcm = (config, freq = 440) => {
  const channels = config.channel_mode === 'mono' ? 1 : 2
  const samples = config.blocks * config.subbands
  const out = new Uint8Array(samples * channels * 2)
  const view = new DataView(out.buffer)
  for (let sample = 0; sample < samples; sample += 1) {
    const value = Math.round(12000 * Math.sin((2 * Math.PI * freq * sample) / config.sampling_frequency))
    for (let channel = 0; channel < channels; channel += 1) {
      view.setInt16((sample * channels + channel) * 2, channel === 1 ? -value : value, true)
    }
  }
  return out
}

const max_abs_difference = (left, right) => {
  let max = 0
  for (let index = 0; index < left.length; index += 1) max = Math.max(max, Math.abs(left[index] - right[index]))
  return max
}

await test('SBC header, frame length and PCM roundtrip follow the A2DP frame layout', () => {
  const config = { ...DEFAULT_SBC_CONFIG }
  assert.equal(frame_length(config), 119)
  const pcm = sine_pcm(config)
  const frame = encode_sbc_frame(pcm, config)
  assert.ok(frame instanceof Uint8Array, frame?.message)
  assert.equal(frame.length, 119)
  assert.deepEqual([...frame.subarray(0, 4)], [0x9c, 0xbf, 0x35, 0x00])
  const header = parse_sbc_header(frame)
  assert.ok(!(header instanceof Error), header?.message)
  assert.deepEqual(header, config)
  const decoded = decode_sbc_frame(frame)
  assert.ok(!(decoded instanceof Error), decoded?.message)
  assert.equal(decoded.pcm.length, pcm.length)
  assert.equal(decoded.channels, 2)
  assert.equal(decoded.samples, 128)
  let energy = 0
  for (let index = 0; index < pcm.length; index += 4) energy += pcm[index]
  assert.ok(energy !== 0)
  assert.ok(decoded.pcm.some((byte) => byte !== 0))
  const stereo = max_abs_difference(pcm, decoded.pcm)
  assert.ok(stereo < 16000, `stereo reconstruction error ${stereo}`)

  const mono = {
    sampling_frequency: 48000,
    channel_mode: 'mono',
    blocks: 8,
    subbands: 4,
    allocation: 'snr',
    bitpool: 37,
  }
  const mono_pcm = sine_pcm(mono, 1000)
  const encoded = encode_sbc(mono_pcm, mono)
  assert.ok(encoded instanceof Uint8Array, encoded?.message)
  assert.equal(encoded.length, frame_length(mono))
  const roundtrip = decode_sbc(encoded)
  assert.ok(roundtrip instanceof Uint8Array, roundtrip?.message)
  assert.equal(roundtrip.length, mono_pcm.length)
  assert.ok(max_abs_difference(mono_pcm, roundtrip) < 12000)
  assert.ok(decode_sbc(Uint8Array.of(0x00, 0x00, 0x00, 0x00)) instanceof Error)
  assert.ok(decode_sbc_frame(frame.subarray(0, 10)) instanceof Error)
})

await test('SBC capability fixtures encode, parse and negotiate bitpool, rate and channels', () => {
  const capabilities = encode_sbc_capabilities(DEFAULT_SBC_CAPABILITIES)
  assert.deepEqual([...capabilities], [0x3f, 0xff, 0x02, 0x35])
  const parsed = parse_sbc_capabilities(capabilities)
  assert.ok(!(parsed instanceof Error), parsed?.message)
  assert.deepEqual(parsed, {
    ...DEFAULT_SBC_CAPABILITIES,
    sampling_frequencies: [...DEFAULT_SBC_CAPABILITIES.sampling_frequencies],
  })
  const codec = encode_sbc_codec_capability(DEFAULT_SBC_CAPABILITIES)
  assert.deepEqual([...codec], [0x00, 0x00, 0x3f, 0xff, 0x02, 0x35])
  assert.deepEqual(parse_sbc_codec_capability(codec), parsed)

  const remote = {
    sampling_frequencies: [48000],
    channel_modes: ['stereo'],
    blocks: [8],
    subbands: [4],
    allocation_methods: ['snr'],
    bitpool_min: 10,
    bitpool_max: 30,
  }
  const negotiated = negotiate_sbc(DEFAULT_SBC_CAPABILITIES, remote)
  assert.ok(!(negotiated instanceof Error), negotiated?.message)
  assert.deepEqual(negotiated, {
    sampling_frequency: 48000,
    channel_mode: 'stereo',
    blocks: 8,
    subbands: 4,
    allocation: 'snr',
    bitpool: 30,
  })
  const limited = negotiate_sbc(DEFAULT_SBC_CAPABILITIES, remote, { max_frame_bytes: 60 })
  assert.ok(!(limited instanceof Error), limited?.message)
  assert.ok(limited.bitpool < 30)
  assert.ok(frame_length(limited) <= 60)
  const impossible = negotiate_sbc(DEFAULT_SBC_CAPABILITIES, { ...remote, sampling_frequencies: [16000] })
  assert.ok(impossible instanceof Error)
  assert.match(impossible.message, /sampling frequency/)
  assert.ok(negotiate_sbc(DEFAULT_SBC_CAPABILITIES, remote, { max_frame_bytes: 8 }) instanceof Error)
  assert.ok(parse_sbc_capabilities(Uint8Array.of(0, 0, 0, 0)) instanceof Error)
  assert.ok(parse_sbc_capabilities(Uint8Array.of(0x30, 0xff, 9, 2)) instanceof Error)
})

await test('libsbc dlopen loader resolves checked symbols and degrades to NO_LIB with notice', async () => {
  const called = []
  const fake_lib = {
    symbol: async (name) => ({
      call: async (...args) => {
        called.push({ name, args })
        if (name === 'sbc_get_frame_length' || name === 'sbc_get_codesize') return 119
        return 0
      },
    }),
    close: async () => {
      called.push({ name: 'close', args: [] })
    },
  }
  const loaded = await load_sbc_library({ library: 'fake-libsbc.so.1', load: async () => fake_lib })
  assert.equal(loaded.available, true)
  assert.equal(loaded.kind, 'libsbc')
  assert.equal(loaded.library, 'fake-libsbc.so.1')
  assert.equal(typeof loaded.calls.encode, 'function')
  assert.equal(typeof loaded.calls.decode, 'function')
  assert.equal(loaded.notice.license, 'LGPL-2.1-or-later')
  assert.match(loaded.notice.text, /LGPL/)
  assert.equal(LIBSBC_NOTICE.relink.length > 0, true)
  await loaded.calls.frame_length(0)
  assert.ok(called.some((entry) => entry.name === 'sbc_get_frame_length'))
  await loaded.lib.close()

  const missing = await load_sbc_library({ load: async () => new Error('no library') })
  assert.equal(missing.available, false)
  assert.equal(missing.code, DXBT.NO_LIB)
  assert.match(missing.error.message, /libsbc\.so\.1|unavailable/)
  assert.equal(missing.notice.license, 'LGPL-2.1-or-later')

  const broken_lib = {
    symbol: async (name) => {
      if (name === 'sbc_encode') throw new Error('missing symbol')
      return { call: async () => 0 }
    },
    close: async () => {},
  }
  const broken = await load_sbc_library({ load: async () => broken_lib })
  assert.equal(broken.available, false)
  assert.equal(broken.code, DXBT.NO_LIB)
  assert.match(broken.error.message, /sbc_encode/)

  const own = await create_sbc_codec({ backend: 'own' })
  assert.equal(is_sbc_available(own), true)
  assert.equal(own.kind, 'own')
  const auto = await create_sbc_codec({ backend: 'auto', load: async () => new Error('missing') })
  assert.equal(auto.kind, 'own')
  assert.equal(auto.available, true)
  assert.ok(typeof auto.fallback === 'string' && auto.fallback.length > 0)
  assert.equal(auto.notice.license, 'LGPL-2.1-or-later')
  const unavailable = await create_sbc_codec({
    backend: 'auto',
    load: async () => new Error('missing'),
    allow_own: false,
  })
  assert.equal(unavailable.available, false)
  assert.equal(unavailable.code, DXBT.NO_LIB)
  const lib_backend = await create_sbc_codec({ backend: 'libsbc', load: async () => new Error('missing') })
  assert.equal(lib_backend.available, false)
  assert.equal(is_hid_device({ uuids: [SDP_UUID.HID] }), true)
})

const SBC_FRAME_FIXTURE =
  '9cbf3500ddccbbbbaaaaaaaa0013da32fc5793ea57baaec4eabf5b9555ada755daf46ead713aafd669a34da5795e9d9f80ff040103f013b897e9f8189d3989355f979dabba6ba2eabc4f55d34d1755e569f2d1eaaf2f7a45fc47f49c0f45d211e49c2017ac226d4bcaf57a595ae2755faec6cad6d3aaed'
const SBC_PCM_FIXTURE = 'c1fdaa01630228ff0503fdfa370b8df6ce0b41f3e50de9f1810fc4f13415e2e8'

await test('known SBC frame fixture decodes and re-encodes identically', () => {
  const config = { ...DEFAULT_SBC_CONFIG }
  const pcm = sine_pcm(config, 440)
  const hex = [...encode_sbc_frame(pcm, config)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  assert.equal(hex, SBC_FRAME_FIXTURE)
  const bytes = new Uint8Array(SBC_FRAME_FIXTURE.match(/.{2}/g).map((pair) => parseInt(pair, 16)))
  assert.equal(bytes.length, 119)
  const decoded = decode_sbc_frame(bytes)
  assert.ok(!(decoded instanceof Error), decoded?.message)
  assert.equal(decoded.pcm.length, pcm.length)
  const prefix = [...decoded.pcm.slice(0, 32)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  assert.equal(prefix, SBC_PCM_FIXTURE)
  assert.deepEqual([...bytes.subarray(0, 4)], [0x9c, 0xbf, 0x35, 0x00])
})

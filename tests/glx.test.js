// GLX wire replies: counts are derived from the config table, alpha matches
// the visual it names, and nested backends never advertise GLX or DRI3.

import { assert, test } from 'test:runner'
import { GLX, GLX_FBCONFIG, GLX_STRING, GLX_TEXTURE_TARGET } from 'rt:x11/server/protocol/glx.js'
import { EXTENSIONS } from 'rt:x11/server/protocol/extensions.js'
import { open_client, request, send, u32 } from './wire.js'
import { create_state } from '../src/server/state.js'
import { advertised, install_extensions } from '../src/server/extensions.js'

const view_of = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const u32_at = (bytes, offset) => view_of(bytes).getUint32(offset, true)

const reply_bytes = (output, name) => {
  assert.ok(output !== null, `${name} produced a reply`)
  return output.bytes
}

const glx_major = (state) => state.byName.get('GLX').major

const fbconfigs_of = (state, client) =>
  reply_bytes(send(state, client, request(glx_major(state), GLX.GetFBConfigs, u32(0))), 'GetFBConfigs')

const visual_configs_of = (state, client) =>
  reply_bytes(send(state, client, request(glx_major(state), GLX.GetVisualConfigs, u32(0))), 'GetVisualConfigs')

const parse_fbconfigs = (bytes) => {
  const count = u32_at(bytes, 8)
  const attribs = u32_at(bytes, 12)
  const configs = []
  let offset = 32
  for (let i = 0; i < count; i++) {
    const pairs = new Map()
    for (let a = 0; a < attribs; a++) {
      pairs.set(u32_at(bytes, offset), u32_at(bytes, offset + 4))
      offset += 8
    }
    configs.push(pairs)
  }
  assert.equal(offset, bytes.length, 'payload ends exactly at the reply boundary')
  return { count, attribs, configs }
}

const visual_at_depth = (screen, id, depth) =>
  screen.depths.some((entry) => entry.depth === depth && entry.visuals.some((visual) => visual.id === id))

const glx_string = (output, name) => {
  const bytes = reply_bytes(output, name)
  const length = u32_at(bytes, 12) - 1
  return new TextDecoder().decode(bytes.subarray(32, 32 + length))
}

const major_of = (name) => 128 + EXTENSIONS.findIndex((extension) => extension.name === name)

await test('GetFBConfigs header counts match the payload', () => {
  const { state, client } = open_client()
  const bytes = fbconfigs_of(state, client)
  assert.equal(u32_at(bytes, 4), bytes.length / 4 - 8, 'length field is derived from bytes written')
  const { count, attribs, configs } = parse_fbconfigs(bytes)
  assert.equal(count, 2, 'two FBConfigs are advertised')
  assert.equal(configs.length, count, 'every advertised config is present')
  assert.ok(attribs > 0, 'each config carries attributes')
})

await test('GetVisualConfigs header counts match the payload', () => {
  const { state, client } = open_client()
  const bytes = visual_configs_of(state, client)
  assert.equal(u32_at(bytes, 4), bytes.length / 4 - 8, 'length field is derived from bytes written')
  const count = u32_at(bytes, 8)
  const props = u32_at(bytes, 12)
  assert.equal(count, 2, 'two visual configs are advertised')
  assert.equal((bytes.length - 32) / 4, count * props, 'payload holds every visual config in full')
})

await test('FBConfigs bind RGB and ARGB to consistent visuals', () => {
  const { state, client } = open_client()
  const { configs } = parse_fbconfigs(fbconfigs_of(state, client))

  const argb = configs.find((pairs) => pairs.get(GLX_FBCONFIG.AlphaSize) === 8)
  assert.ok(argb !== undefined, 'an ARGB config is advertised')
  assert.ok(visual_at_depth(state.screen, argb.get(GLX_FBCONFIG.VisualID), 32), 'ARGB config names a depth-32 visual')
  assert.equal(argb.get(GLX_FBCONFIG.BufferSize), 32, 'ARGB buffer size includes alpha')

  const rgb = configs.find((pairs) => pairs.get(GLX_FBCONFIG.VisualID) === state.screen.rootVisual)
  assert.ok(rgb !== undefined, 'an RGB config names the root visual')
  assert.equal(rgb.get(GLX_FBCONFIG.AlphaSize), 0, 'RGB config has no alpha')
  assert.equal(rgb.get(GLX_FBCONFIG.BufferSize), 24, 'RGB buffer size matches its components')
})

await test('FBConfigs advertise every texture target the driver exposes', () => {
  const { state, client } = open_client()
  const { configs } = parse_fbconfigs(fbconfigs_of(state, client))
  const all_targets = GLX_TEXTURE_TARGET.Bit1D | GLX_TEXTURE_TARGET.Bit2D | GLX_TEXTURE_TARGET.BitRectangle
  assert.equal(GLX_TEXTURE_TARGET.Bit1D, 0x1, 'GLX_TEXTURE_1D_BIT_EXT')
  assert.equal(GLX_TEXTURE_TARGET.Bit2D, 0x2, 'GLX_TEXTURE_2D_BIT_EXT')
  assert.equal(GLX_TEXTURE_TARGET.BitRectangle, 0x4, 'GLX_TEXTURE_RECTANGLE_BIT_EXT')
  for (const pairs of configs) {
    assert.equal(pairs.get(GLX_FBCONFIG.BindToTextureTargets), all_targets, 'targets match the DRI config')
  }
})

await test('GetVisualConfigs prelude pairs the visual id with its alpha size', () => {
  const { state, client } = open_client()
  const bytes = visual_configs_of(state, client)
  const props = u32_at(bytes, 12)
  const word = (index, offset) => u32_at(bytes, 32 + index * props * 4 + offset * 4)
  assert.equal(word(0, 0), state.screen.rootVisual, 'first visual is the root visual')
  assert.equal(word(0, 6), 0, 'root visual has no alpha')
  assert.equal(word(1, 0), state.screen.rootVisual + 2, 'second visual is the ARGB visual')
  assert.equal(word(1, 6), 8, 'ARGB visual has an alpha channel')
})

await test('GLX version, vendor and extension strings agree', () => {
  const { state, client } = open_client()
  const major = glx_major(state)

  const version = reply_bytes(
    send(state, client, request(major, GLX.QueryVersion, [...u32(1), ...u32(4)])),
    'QueryVersion',
  )
  const serverMajor = u32_at(version, 8)
  const serverMinor = u32_at(version, 12)

  const version_string = glx_string(
    send(state, client, request(major, GLX.QueryServerString, [...u32(0), ...u32(GLX_STRING.Version)])),
    'QueryServerString Version',
  )
  assert.equal(version_string, `${serverMajor}.${serverMinor}`, 'version string matches QueryVersion')

  const vendor = glx_string(
    send(state, client, request(major, GLX.QueryServerString, [...u32(0), ...u32(GLX_STRING.Vendor)])),
    'QueryServerString Vendor',
  )
  assert.equal(vendor, 'dominux')

  const extensions_by_name = glx_string(
    send(state, client, request(major, GLX.QueryServerString, [...u32(0), ...u32(GLX_STRING.Extensions)])),
    'QueryServerString Extensions',
  )
  const extensions_by_query = glx_string(
    send(state, client, request(major, GLX.QueryExtensionsString, u32(0))),
    'QueryExtensionsString',
  )
  assert.equal(extensions_by_name, extensions_by_query, 'extension namespace is consistent')
  assert.ok(extensions_by_query.split(' ').includes('GLX_ARB_create_context'), 'known extension is advertised')
})

await test('nested backends hide GLX and DRI3, headless and DRM keep them', () => {
  const nested = { config: { nested: true } }
  const headless = { config: { allowHeadless: true } }
  const drm = { config: {} }
  assert.equal(advertised(nested, 'GLX'), false)
  assert.equal(advertised(nested, 'DRI3'), false)
  assert.equal(advertised(headless, 'GLX'), true, 'DRI3 opens its own render node')
  assert.equal(advertised(headless, 'DRI3'), true)
  assert.equal(advertised(drm, 'GLX'), true)
  assert.equal(advertised(drm, 'DRI3'), true)
  assert.equal(advertised(nested, 'RENDER'), true, 'non-DRM extensions stay advertised')
})

await test('unadvertised extensions stay out of byName and byMajor', () => {
  const nested = create_state({ config: { nested: true } })
  install_extensions(nested)
  assert.equal(nested.byName.get('GLX'), undefined)
  assert.equal(nested.byName.get('DRI3'), undefined)
  assert.equal(nested.byMajor.get(major_of('GLX')), undefined)
  assert.equal(nested.byMajor.get(major_of('DRI3')), undefined)

  const drm = create_state({ config: {} })
  install_extensions(drm)
  assert.equal(drm.byName.get('GLX').major, major_of('GLX'), 'majors stay in EXTENSIONS order')
  assert.equal(drm.byName.get('DRI3').major, major_of('DRI3'), 'majors stay in EXTENSIONS order')
})

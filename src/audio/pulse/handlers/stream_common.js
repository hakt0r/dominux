// stream_common — shared stream lookup, allocation and validation helpers.

import { plist_set } from '../proplist.js'
import {
  valid_cvolume,
  valid_m1_channel_map,
  valid_m1_sample_spec,
  sample_width,
} from '../sample.js'

export const clone_spec = (spec) => ({ format: spec.format, channels: spec.channels, rate: spec.rate })
export const clone_map = (map) => ({ channels: map.channels, positions: [...map.positions] })
export const frame_size_of = (spec) => sample_width(spec.format) * spec.channels

export const find_stream = (state, client_index, direction, channel) => {
  const map = direction === 'playback' ? state.sink_inputs : state.source_outputs
  for (const record of map.values()) {
    if (record.client === client_index && record.channel === channel) return record
  }
  return null
}

export const find_stream_by_index = (state, direction, index) => {
  const map = direction === 'playback' ? state.sink_inputs : state.source_outputs
  return map.get(index) ?? null
}

export const allocate_channel = (context, direction) => {
  if (typeof context.session?.allocate_channel === 'function') {
    return context.session.allocate_channel(direction)
  }
  const key = direction === 'playback' ? 'next_playback' : 'next_record'
  const value = context.client[key] ?? 0
  context.client[key] = value + 1
  return value
}

export const proplist_of = (proplist, name) => {
  const map = proplist instanceof Map ? new Map(proplist) : new Map()
  if (typeof name === 'string' && name !== '' && !map.has('media.name')) {
    plist_set(map, 'media.name', name)
  }
  return map
}

export const validate_stream_request = (request, volume) => {
  if (request.formats.length > 0) return new Error('audio: format lists are not supported')
  if (!valid_m1_sample_spec(request.sample_spec)) return new Error('audio: invalid sample spec')
  if (!valid_m1_channel_map(request.channel_map, request.sample_spec.channels)) {
    return new Error('audio: invalid channel map')
  }
  if (volume !== null && (!valid_cvolume(volume) || volume.channels !== request.sample_spec.channels)) {
    return new Error('audio: invalid cvolume')
  }
  return null
}

export const mark_dirty = (context) => {
  if (context.service !== undefined && context.service !== null) context.service.state_dirty = true
}

export const apply_engine = async (context, call, fallback = null) => {
  const result = await Promise.resolve()
    .then(() => call())
    .catch((error) => error)
  if (result instanceof Error) return { error: result }
  return { value: result === undefined ? fallback : result }
}


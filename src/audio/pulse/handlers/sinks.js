// sinks handlers — sink introspection, lookup and volume/mute.

import {
  endpoint_info,
  endpoint_info_list,
  endpoint_lookup,
  endpoint_mute,
  endpoint_suspend,
  endpoint_volume,
} from './endpoint.js'

export const get_sink_info = endpoint_info('sink')
export const get_sink_info_list = endpoint_info_list('sink')
export const lookup_sink = endpoint_lookup('sink')
export const set_sink_volume = endpoint_volume('sink')
export const set_sink_mute = endpoint_mute('sink')
export const suspend_sink = endpoint_suspend('sink')

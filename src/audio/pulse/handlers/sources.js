// sources handlers — source introspection, lookup and volume/mute.

import {
  endpoint_info,
  endpoint_info_list,
  endpoint_lookup,
  endpoint_mute,
  endpoint_suspend,
  endpoint_volume,
} from './endpoint.js'

export const get_source_info = endpoint_info('source')
export const get_source_info_list = endpoint_info_list('source')
export const lookup_source = endpoint_lookup('source')
export const set_source_volume = endpoint_volume('source')
export const set_source_mute = endpoint_mute('source')
export const suspend_source = endpoint_suspend('source')

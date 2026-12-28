import {
  ERROR_INVALID,
  ERROR_NOENTITY,
  INVALID_INDEX,
  SUBSCRIPTION_EVENT_SINK,
  SUBSCRIPTION_EVENT_SOURCE,
} from '../constants.js'
import { command_error } from '../request.js'
import { find_card, find_card_by_name } from '../../service/cards.js'
import {
  default_sink,
  default_source,
  find_sink,
  find_sink_by_name,
  find_source,
  find_source_by_name,
} from '../../service/state.js'
export const find_endpoint_by_index = (
  state,
  kind,
  index,
) => (kind === 'sink' ? find_sink(state, index) : find_source(state, index))
export const find_endpoint_by_name = (
  state,
  kind,
  name,
) => (kind === 'sink' ? find_sink_by_name(state, name) : find_source_by_name(state, name))
export const find_endpoint_default = (state, kind) => (kind === 'sink' ? default_sink(state) : default_source(state))
export const facility_of = (kind) => (kind === 'sink' ? SUBSCRIPTION_EVENT_SINK : SUBSCRIPTION_EVENT_SOURCE)
export const resolve_selector = (state, kind, index, name) => {
  if ((index !== INVALID_INDEX) === (name !== null)) return new Error('audio: invalid endpoint selector')
  const record = index !== INVALID_INDEX
    ? find_endpoint_by_index(state, kind, index)
    : find_endpoint_by_name(state, kind, name)
  return record === null ? new Error('audio: endpoint not found') : record
}
export const resolve_card = (state, index, name) => {
  if ((index !== INVALID_INDEX) === (name !== null)) return new Error('audio: invalid card selector')
  const card = index !== INVALID_INDEX ? find_card(state, index) : find_card_by_name(state, name)
  return card === null ? new Error('audio: card not found') : card
}
export const selector_error = (value) => command_error(/selector/.test(value.message) ? ERROR_INVALID : ERROR_NOENTITY)

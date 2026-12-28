// subscribe handlers — SUBSCRIBE mask registration.

import { ERROR_INVALID } from '../constants.js'
import { command_error, protocol_error, read_request, reply_result } from '../request.js'
import { simple_ack } from '../serialize.js'
import { set_subscription, valid_subscription_mask } from '../../service/events.js'

export const subscribe = (context, reader, tag) => {
  const parsed = read_request(reader, ['u32'])
  if (!parsed.ok) return protocol_error()
  const mask = parsed.values[0]
  if (!valid_subscription_mask(mask)) return command_error(ERROR_INVALID)
  const result = set_subscription(context.client, mask)
  if (result instanceof Error) return command_error(ERROR_INVALID)
  return reply_result(simple_ack(tag))
}

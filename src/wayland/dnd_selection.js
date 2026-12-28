import { the_error } from '../async.js'
import { client_of } from './dnd_drag.js'
import { targets_bytes, x_target_for } from './mimes.js'
const selection_drag = (drags) =>
  [...drags.values()].reverse().find((entry) =>
    entry.kind === 'wayland-source' && (entry.state === 'dropping' || entry.state === 'dragging')
  ) ?? null
const answer_targets = ({ state, drag, window, client, request, property, atom }) =>
  property.write(
    window,
    client,
    request,
    targets_bytes(drag.mimes, client.little, state.atoms),
    atom('ATOM'),
    32,
  ) && null
export const create_selection_answerer = ({ state, drags, property, atom, call, read }) => (request) => {
  const drag = selection_drag(drags)
  const window = state.resources.get(request.requestor)
  const client = client_of(state, window)
  if (drag === null || window === undefined || client === null) return property.fail(window, client, request)
  const target = state.atoms.name(request.target)
  if (target === 'TARGETS') return answer_targets({ state, drag, window, client, request, property, atom })
  const mime = drag.mimes.find((candidate) => x_target_for(candidate) === target)
  if (mime === undefined) return property.fail(window, client, request)
  call('drag_read', drag.id, mime).then((fd) => {
    if (!(fd >= 0)) return (property.fail(window, client, request), null)
    return read.start(fd, { request, drag })
  }).catch(the_error)
  return null
}

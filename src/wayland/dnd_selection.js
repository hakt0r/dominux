// dnd_selection — answers XdndSelection requests by reading the Wayland drag source.

import { targets_bytes, x_target_for } from './mimes.js'
import { create_property_writer, create_read_pump } from './xfer.js'

const the_error = (error) => error

export const create_drag_selection_reader = ({ state, now, atom, call, drags, io_of }) => {
  const property = create_property_writer({ state, now, atom })

  const answer = (context, data) => {
    const request = context.request
    const window = state.resources.get(request.requestor)
    const client = (state.clients ?? []).find((entry) => entry.id === window?.owner) ?? null
    if (window === undefined || client === null) return
    property.write(window, client, request, data, request.target, 8)
  }

  const read = create_read_pump({ io_of, on_complete: answer })

  const request = (selectionRequest) => {
    const drag = [...drags.values()].reverse().find((entry) => entry.kind === 'wayland-source' &&
      (entry.state === 'dropping' || entry.state === 'dragging')) ?? null
    const window = state.resources.get(selectionRequest.requestor)
    const client = (state.clients ?? []).find((entry) => entry.id === window?.owner) ?? null
    if (drag === null || window === undefined || client === null) {
      property.fail(window, client, selectionRequest)
      return null
    }
    const target = state.atoms.name(selectionRequest.target)
    if (target === 'TARGETS') {
      property.write(window, client, selectionRequest,
        targets_bytes(drag.mimes, client.little, state.atoms), atom('ATOM'), 32)
      return null
    }
    const mime = drag.mimes.find((candidate) => x_target_for(candidate) === target)
    if (mime === undefined) {
      property.fail(window, client, selectionRequest)
      return null
    }
    call('drag_read', drag.id, mime).then((fd) => {
      if (!(fd >= 0)) {
        property.fail(window, client, selectionRequest)
        return null
      }
      return read.start(fd, { request: selectionRequest, drag })
    }).catch(the_error)
    return null
  }

  return { request, read, property }
}

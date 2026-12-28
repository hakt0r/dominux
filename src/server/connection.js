// connection — bind dominux's screen, auth and resources to the shared engine.

import { create_server } from 'rt:x11/server'
import { cookie_matches, find_cookie } from 'rt:x11/server/protocol/xauth.js'
import { PIXMAP_FORMATS, screen_setup } from './state.js'
import { dispatch } from './dispatch.js'
import { free_client_resources } from 'rt:x11/server/resources.js'
import { peer_allowed } from 'rt:x11/server/access.js'
import { drawable_destroy } from './drawables.js'

const retains_after_close = (client) => client?.closeDownMode === 1 || client?.closeDownMode === 2

export const free_resources = (state, client, destroy_window) => {
  if (!retains_after_close(client)) {
    for (const record of state.resources.values()) {
      if (record.owner !== client.id || record.type !== 'pixmap') continue
      drawable_destroy(state, record)
    }
  }
  free_client_resources(state, client, destroy_window)
}

const setup_screen = (state) => {
  const screen = screen_setup(state)
  const view = state.view
  if (view?.active !== true) return screen
  const mm = view.toLogical(screen.mmWidth, screen.mmHeight)
  return { ...screen, width: view.width, height: view.height, mmWidth: mm.x, mmHeight: mm.y }
}

const accept_setup = (state, client, setup) => {
  if (!peer_allowed(state.access, client.transport, client.address)) return false
  if (state.config.noauth === true) return true
  const entries = state.xauthEntries ?? null
  if (entries === null) return state.config.requireAuth !== true
  const expected = find_cookie(entries, state.config.display ?? 0)
  if (expected === null) return state.config.requireAuth !== true
  return setup.authName === 'MIT-MAGIC-COOKIE-1' && cookie_matches(expected, setup.authData)
}

const server = create_server({
  dispatch,
  screen: setup_screen,
  pixmap_formats: PIXMAP_FORMATS,
  accept_setup,
  free_client_resources: free_resources,
})

export const {
  create_client,
  receive,
  keep_remainder,
  close_client,
  release_client_id,
} = server

const event_seen = new Map()

export const take_output = (client) => {
  if (client.id === 1) {
    for (const part of client.out) {
      if (part.length >= 1 && part[0] >= 2 && part[0] <= 40) {
        const key = part[0]
        const count = (event_seen.get(key) ?? 0) + 1
        event_seen.set(key, count)
        if (count <= 3 || count % 1000 === 0) {
          console.error(`XEVENT c=${client.id} code=${part[0]} detail=${part[1]} len=${part.length} n=${count} hex=${Array.from(part.subarray(0, 32)).map((b) => b.toString(16).padStart(2, '0')).join('')}`)
        }
      }
    }
  }
  return server.take_output(client)
}

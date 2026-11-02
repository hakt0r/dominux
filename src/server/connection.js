// connection — bind dominux's screen, auth and resources to the shared engine.

import { create_server } from 'rt:x11/server'
import { cookie_matches, find_cookie } from 'rt:x11/server/protocol/xauth.js'
import { PIXMAP_FORMATS, screen_setup } from './state.js'
import { dispatch } from './dispatch.js'
import { free_client_resources } from 'rt:x11/server/resources.js'
import { peer_allowed } from 'rt:x11/server/access.js'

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

export const {
  create_client,
  receive,
  take_output,
  keep_remainder,
  close_client,
  release_client_id,
} = create_server({
  dispatch,
  screen: setup_screen,
  pixmap_formats: PIXMAP_FORMATS,
  accept_setup,
  free_client_resources,
})

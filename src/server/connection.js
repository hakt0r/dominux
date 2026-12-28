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
      if (record.owner === client.id && record.type === 'pixmap') drawable_destroy(state, record)
    }
  }
  free_client_resources(state, client, destroy_window)
}
const setup_screen = (state) => {
  const screen = screen_setup(state)
  if (state.view?.active !== true) return screen
  const mm = state.view.toLogical(screen.mmWidth, screen.mmHeight)
  return { ...screen, width: state.view.width, height: state.view.height, mmWidth: mm.x, mmHeight: mm.y }
}
const accept_setup = (state, client, setup) => {
  if (!peer_allowed(state.access, client.transport, client.address)) return false
  if (state.config.noauth === true) return true
  const expected = state.xauthEntries == null ? null : find_cookie(state.xauthEntries, state.config.display ?? 0)
  if (expected === null) return state.config.requireAuth !== true
  return setup.authName === 'MIT-MAGIC-COOKIE-1' && cookie_matches(expected, setup.authData)
}
export const { create_client, receive, keep_remainder, close_client, release_client_id, take_output } = create_server({
  dispatch,
  screen: setup_screen,
  pixmap_formats: PIXMAP_FORMATS,
  accept_setup,
  free_client_resources: free_resources,
})

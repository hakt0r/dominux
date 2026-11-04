// audio — the PipeWire provider. The native client owns the graph connection
// and pushes one snapshot per change; this module only polls that snapshot and
// turns it into a bar element and a menu.

import { create_provider } from '../provider.js'
import { parse_action } from './actions.js'
import { create_native_backend } from './backend.js'
import { audio_menu } from './menu.js'
import { next_expansion } from './nav.js'
import { perform } from './perform.js'
import { audio_element, empty_state, normalize_state } from './state.js'

const AUDIO_INTERVAL = 1000
const RECONCILE_MS = 30_000
const RETRY_MS = 30_000
const TITLE = 'Audio'
const ICON = '󰕾'
const CLOSES = Object.freeze(['sink', 'source', 'profile', 'port'])

const the_error = (error) => error

export const create_audio = ({ backend = null, interval = AUDIO_INTERVAL } = {}) => {
  let state = empty_state()
  let failure = ''
  let action_failure = ''
  let client = backend
  let reconciled = null
  let blocked = 0
  let expanded = ''
  let levels = null

  const shown = () => action_failure || failure

  const read_levels = async () => {
    if (client === null || typeof client.readLevels !== 'function') return null
    const value = await client.readLevels().catch(the_error)
    return value instanceof Error ? levels : value
  }

  const adopt_levels = (value) => {
    levels = value
  }

  const ensure = async (now) => {
    if (client !== null) return client
    if (now < blocked) return null
    const made = await create_native_backend().catch(the_error)
    if (made instanceof Error) {
      failure = made.message
      blocked = now + RETRY_MS
      return null
    }
    client = made
    return client
  }

  const adopt = (raw) => {
    if (raw instanceof Error) failure = raw.message
    else if (raw !== null) {
      state = normalize_state(raw)
      failure = ''
    }
  }

  const load = async ({ now }) => {
    const live = await ensure(now)
    if (live === null) return
    if (reconciled === null || now - reconciled >= RECONCILE_MS) {
      reconciled = now
      await live.reconcile().catch(the_error)
    }
    adopt(await live.poll().catch(the_error))
    adopt_levels(await read_levels())
  }

  const act = async (action) => {
    const next = next_expansion(expanded, action)
    if (next !== null) {
      expanded = next
      return
    }
    const parsed = parse_action(action)
    if (parsed === null) {
      action_failure = `unknown action: ${action}`
      return
    }
    const live = await ensure(Date.now())
    if (live === null) return
    const result = await perform(parsed, state, live).catch(the_error)
    if (result instanceof Error) {
      action_failure = result.message
      return
    }
    state = result.state
    if (CLOSES.includes(parsed.kind)) expanded = ''
    action_failure = result.error === null ? '' : result.error.message
  }

  return create_provider({
    id: 'audio',
    title: TITLE,
    icon: ICON,
    interval,
    update: load,
    element: () => {
      read_levels().then(adopt_levels, the_error)
      return audio_element(state, shown(), levels)
    },
    menu: () => audio_menu(state, { failure: shown(), expanded }),
    act,
  })
}

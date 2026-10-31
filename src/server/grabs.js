// grabs — passive key and button grabs. A grab is consulted before ordinary
// focus delivery; without it a window manager never sees its mod-key bindings.
//
// Matching follows the X rule that Lock and Mod2 (Caps Lock and Num Lock) are
// ignored, so a grab keeps working with either key latched.

import { key_event } from '../protocol/events.js'
import { deliver_to_client } from './events.js'

export const ANY_KEY = 0
export const ANY_BUTTON = 0
export const ANY_MODIFIER = 0x8000
const IGNORED_MODIFIERS = 0x02 | 0x10

export const create_grabs = () => ({ keys: [], buttons: [], key: null, button: null })

const store = (state) => state.input.grabs ?? (state.input.grabs = create_grabs())

const live = (grab) => grab.client.closed !== true

const same_modifiers = (grab, modifiers) =>
  grab.modifiers === ANY_MODIFIER ||
  (grab.modifiers & ~IGNORED_MODIFIERS) === (modifiers & ~IGNORED_MODIFIERS)

const record_of = (state, id) => {
  const record = state.resources.get(id)
  return record === undefined ? null : record
}

const chain_of = (state, record) => {
  const chain = []
  let current = record
  while (current !== null && current !== undefined) {
    chain.push(current)
    current = current.parent === 0 ? null : record_of(state, current.parent)
  }
  return chain
}

const choose = (grabs, chain, code, anyCode, modifiers) => {
  let best = null
  let depth = Number.POSITIVE_INFINITY
  for (let index = 0; index < grabs.length; index++) {
    const grab = grabs[index]
    if (!live(grab)) continue
    if (grab.code !== anyCode && grab.code !== code) continue
    if (!same_modifiers(grab, modifiers)) continue
    const found = chain.findIndex((record) => record.id === grab.window)
    if (found === -1) continue
    if (found < depth || (found === depth && best !== null)) {
      best = grab
      depth = found
    }
  }
  return best
}

const event_fields = (state, window, stateMask) => {
  const { x, y } = state.input.pointer
  return {
    time: state.time,
    root: state.screen.root,
    event: window.id,
    child: 0,
    rootX: x,
    rootY: y,
    eventX: x,
    eventY: y,
    state: stateMask,
    sameScreen: true,
  }
}

const send = (state, grab, type, detail, stateMask) => {
  const window = record_of(state, grab.window)
  if (window === null) return
  const fields = event_fields(state, window, stateMask)
  deliver_to_client(grab.client, key_event(type, grab.client.sequence & 0xffff, { ...fields, keycode: detail }, grab.client.little))
}

export const grab_key = (state, grab) => {
  const record = record_of(state, grab.window)
  if (record === null || record.type !== 'window') return false
  const grabs = store(state)
  const existing = grabs.keys.findIndex((other) =>
    other.client === grab.client && other.window === grab.window &&
    other.code === grab.code && other.modifiers === grab.modifiers)
  if (existing === -1) grabs.keys.push(grab)
  else grabs.keys[existing] = grab
  return true
}

export const ungrab_key = (state, { client, window, code, modifiers }) => {
  const grabs = store(state)
  grabs.keys = grabs.keys.filter((grab) =>
    !(grab.client === client && (window === 0 || grab.window === window) &&
      (code === ANY_KEY || grab.code === code) &&
      (modifiers === ANY_MODIFIER || grab.modifiers === modifiers)))
}

export const grab_button = (state, grab) => {
  const record = record_of(state, grab.window)
  if (record === null || record.type !== 'window') return false
  const grabs = store(state)
  const existing = grabs.buttons.findIndex((other) =>
    other.client === grab.client && other.window === grab.window &&
    other.code === grab.code && other.modifiers === grab.modifiers)
  if (existing === -1) grabs.buttons.push(grab)
  else grabs.buttons[existing] = grab
  return true
}

export const ungrab_button = (state, { client, window, code, modifiers }) => {
  const grabs = store(state)
  grabs.buttons = grabs.buttons.filter((grab) =>
    !(grab.client === client && (window === 0 || grab.window === window) &&
      (code === ANY_BUTTON || grab.code === code) &&
      (modifiers === ANY_MODIFIER || grab.modifiers === modifiers)))
}

export const claim_key = (state, { code, pressed, modifiers, focus, stateMask }) => {
  const grabs = store(state)
  const active = grabs.key
  if (active !== null) {
    if (!live(active) || record_of(state, active.window) === null) grabs.key = null
    else if (active.code === code) {
      send(state, active, pressed ? 2 : 3, code, stateMask)
      if (!pressed) grabs.key = null
      return true
    }
  }
  if (!pressed) return false
  const grab = choose(grabs.keys, chain_of(state, focus), code, ANY_KEY, modifiers)
  if (grab === null) return false
  grabs.key = grab
  send(state, grab, 2, code, stateMask)
  return true
}

export const claim_button = (state, { code, pressed, modifiers, focus, stateMask }) => {
  const grabs = store(state)
  const active = grabs.button
  if (active !== null) {
    if (!live(active) || record_of(state, active.window) === null) grabs.button = null
    else if (active.code === code) {
      send(state, active, pressed ? 4 : 5, code, stateMask)
      if (!pressed) grabs.button = null
      return true
    }
  }
  if (!pressed) return false
  const grab = choose(grabs.buttons, chain_of(state, focus), code, ANY_BUTTON, modifiers)
  if (grab === null) return false
  grabs.button = grab
  send(state, grab, 4, code, stateMask)
  return true
}

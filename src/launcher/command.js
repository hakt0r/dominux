// command — the Quicksilver sentence: an object, a verb, and the verb's
// argument. One reducer owns the three panes; results.js decides the rows and
// the caller runs the effect. No clock reads beyond the injected one.

import { default_action, find_action } from './model.js'
import { actions_for, indirects_for, objects_for, row_models } from './results.js'

const STAGES = Object.freeze(['object', 'action', 'indirect'])
const EMPTY = Object.freeze([])
const the_none = Object.freeze({ changed: false, effect: null })
const INITIAL = Object.freeze({
  stage: 0,
  queries: Object.freeze(['', '', '']),
  cursors: Object.freeze([0, 0, 0]),
  object: null,
  action: null,
})

const replace = (list, index, value) => list.map((entry, at) => (at === index ? value : entry))
const clamp = (value, count) => Math.max(0, Math.min(value, Math.max(0, count - 1)))
const index_of = (list, item) => Math.max(0, list.indexOf(item))

export const command_key = ({ object, action, indirect }) =>
  `command:${object.id}|${action.id}|${indirect === null ? '' : indirect.id}`

export const create_command = ({ objects = EMPTY, actions = EMPTY, usage = null, clock = () => Date.now() } = {}) => {
  let state = INITIAL

  const now = () => Number(clock()) || 0
  const options = () => ({ usage, now: now() })

  const rows_for = (target) => {
    if (target.stage === 1) return actions_for(target.object, target.queries[1], actions, options())
    if (target.stage === 2) return indirects_for(target.action, target.queries[2], objects, options())
    return objects_for(target.queries[0], objects, options())
  }

  const rows = () => rows_for(state)
  const cursor = () => clamp(state.cursors[state.stage], rows().length)
  const current = () => rows()[cursor()] ?? null

  const patch = (delta) => {
    state = Object.freeze({ ...state, ...delta })
    return true
  }

  const act = (mutate) => ({ changed: mutate() === true, effect: null })

  const move_to = (stage, chosen = {}) => patch({ ...chosen, stage, cursors: replace(state.cursors, stage, 0) })

  const set_query = (text) =>
    patch({ queries: replace(state.queries, state.stage, String(text ?? '')), cursors: replace(state.cursors, state.stage, 0) })

  const select = (index) =>
    patch({ cursors: replace(state.cursors, state.stage, clamp(index, rows().length)) })

  const step = (delta) =>
    patch({ cursors: replace(state.cursors, state.stage, clamp(cursor() + delta, rows().length)) })

  const advance = () => {
    if (state.stage === 0) {
      const object = current()
      return object === null ? false : move_to(1, { object })
    }
    if (state.stage === 1) {
      const action = current()
      if (action === null) return false
      return action.indirect === null ? move_to(0, { object: null, action: null }) : move_to(2, { action })
    }
    return move_to(0, { object: null, action: null })
  }

  const retreat = () => {
    if (state.stage === 2) {
      const list = actions_for(state.object, state.queries[1], actions, options())
      return patch({ action: null, stage: 1, cursors: replace(state.cursors, 1, index_of(list, state.action)) })
    }
    if (state.stage === 1) return move_to(0, { object: null, action: null })
    return false
  }

  const backspace = () => {
    const text = state.queries[state.stage]
    return text === '' ? retreat() : set_query(text.slice(0, -1))
  }

  const default_for = (object) => {
    const list = actions_for(object, '', actions, options())
    return find_action(list, default_action(object.type)) ?? list[0] ?? null
  }

  const pair_for_run = () => {
    if (state.stage === 2) {
      const indirect = current()
      return indirect === null ? null : { object: state.object, action: state.action, indirect }
    }
    if (state.stage === 1) {
      const action = current()
      return action === null ? null : { object: state.object, action, indirect: null }
    }
    const object = current()
    const action = object === null ? null : default_for(object)
    return action === null ? null : { object, action, indirect: null }
  }

  const complete = (object, action, indirect) => {
    if (usage !== null) {
      usage.bump(`object:${object.id}`)
      usage.bump(`action:${action.id}`)
      usage.bump(command_key({ object, action, indirect }))
    }
    return { changed: true, effect: Object.freeze({ type: 'run', object, action, indirect }) }
  }

  const run = () => {
    const pair = pair_for_run()
    if (pair === null) return the_none
    if (pair.action.indirect !== null && pair.indirect === null) {
      return act(() => move_to(2, { object: pair.object, action: pair.action }))
    }
    return complete(pair.object, pair.action, pair.indirect)
  }

  const chosen_of = (stage) => {
    if (stage === 0) return state.stage === 0 || state.object === null ? '' : state.object.label
    if (stage === 1) return state.action === null ? '' : state.action.label
    return ''
  }

  const pane = (stage) => {
    const active = stage === state.stage
    const list = active ? rows() : EMPTY
    return Object.freeze({
      role: STAGES[stage],
      open: stage <= state.stage,
      active,
      query: state.queries[stage],
      cursor: active ? clamp(state.cursors[stage], list.length) : 0,
      chosen: chosen_of(stage),
      rows: active ? row_models(list) : EMPTY,
    })
  }

  const view = () =>
    Object.freeze({
      title: 'dominux launcher',
      subtitle: `${objects.length} objects · ${actions.length} actions`,
      stage: state.stage,
      panes: Object.freeze([0, 1, 2].map(pane)),
    })

  const key = (event = {}) => {
    switch (event.type) {
      case 'query':
        return act(() => set_query(event.text))
      case 'append':
        return act(() => set_query(state.queries[state.stage] + String(event.text ?? '')))
      case 'step':
        return act(() => step(Number(event.delta) || 0))
      case 'select':
        return act(() => select(Number(event.index) || 0))
      case 'next':
        return act(advance)
      case 'prev':
        return act(retreat)
      case 'backspace':
        return act(backspace)
      case 'run':
        return run()
      case 'dismiss':
        return { changed: false, effect: Object.freeze({ type: 'close' }) }
      default:
        return the_none
    }
  }

  return Object.freeze({
    key,
    view,
    reset: () => patch(INITIAL),
    get stage() {
      return state.stage
    },
  })
}

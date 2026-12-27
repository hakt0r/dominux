// command — the Quicksilver sentence: an object, a verb, and the verb's
// argument. One reducer owns the three panes; results.js decides the rows and
// the caller runs the effect. No clock reads beyond the injected one.

import { ANY, create_object, default_action, find_action } from './model.js'
import { actions_for, indirects_for, objects_for, row_models } from './results.js'

const STAGES = Object.freeze(['object', 'action', 'indirect'])
const EMPTY = Object.freeze([])
const BLANK_QUERIES = Object.freeze(['', '', ''])
const BLANK_CURSORS = Object.freeze([0, 0, 0])
const BROWSE_TYPES = Object.freeze(['folder', 'collection'])
const the_none = Object.freeze({ changed: false, effect: null })

const INITIAL = Object.freeze({
  stage: 0,
  queries: BLANK_QUERIES,
  cursors: BLANK_CURSORS,
  entries: EMPTY,
  scope: EMPTY,
  object: null,
  action: null,
  form: null,
})

const replace = (list, index, value) => list.map((entry, at) => (at === index ? value : entry))
const clamp = (value, count) => Math.max(0, Math.min(value, Math.max(0, count - 1)))
const index_of = (list, item) => Math.max(0, list.indexOf(item))
const is_up = (object) => object?.payload?.up === true
const browsable = (object) => BROWSE_TYPES.includes(object.type)

const field_name = (field, at = 0) => String(field?.name ?? field?.id ?? field?.label ?? `field${at}`)
const field_label = (field, at = 0) => String(field?.label ?? field_name(field, at))
const field_secret = (field) => field?.secret === true || field?.type === 'secret'
const fields_of = (action) => (Array.isArray(action?.fields) ? action.fields : EMPTY)
const has_fields = (action) => fields_of(action).length > 0

const form_of = (action) =>
  Object.freeze({
    action,
    index: 0,
    values: Object.freeze(fields_of(action).map((field) => String(field?.value ?? field?.default ?? ''))),
  })

const collected = (form) =>
  Object.freeze(
    Object.fromEntries(fields_of(form.action).map((field, at) => [field_name(field, at), form.values[at] ?? ''])),
  )

const indirect_name = (indirect) => {
  if (indirect === ANY) return 'anything'
  return Array.isArray(indirect) ? indirect.join(' / ') : String(indirect ?? '')
}

export const command_key = ({ object, action, indirect }) =>
  `command:${object.id}|${action.id}|${indirect === null ? '' : indirect.id}`

export const create_command = ({ objects = EMPTY, actions = EMPTY, usage = null, clock = () => Date.now() } = {}) => {
  const base = Object.freeze([...objects])
  let state = Object.freeze({ ...INITIAL, entries: base })
  let ranked = null
  const hints = new WeakMap()

  const now = () => Number(clock()) || 0
  const options = () => ({ usage, now: now() })

  const rank_rows = (current) => {
    if (current.stage === 1) return actions_for(current.object, current.queries[1], actions, options())
    if (current.stage === 2) return indirects_for(current.action, current.queries[2], base, options())
    return objects_for(current.queries[0], current.entries, options())
  }

  const rows = () => {
    if (ranked !== null && ranked.state === state) return ranked.rows
    const list = rank_rows(state)
    ranked = { state, rows: list }
    return list
  }

  const cursor = () => clamp(state.cursors[state.stage], rows().length)
  const current = () => rows()[cursor()] ?? null

  const patch = (delta) => {
    state = Object.freeze({ ...state, ...delta })
    return true
  }

  const act = (mutate) => ({ changed: mutate() === true, effect: null })

  const move_to = (stage, chosen = {}) =>
    patch({ form: null, ...chosen, stage, cursors: replace(state.cursors, stage, 0) })

  const set_query = (text) =>
    patch({
      queries: replace(state.queries, state.stage, String(text ?? '')),
      cursors: replace(state.cursors, state.stage, 0),
    })

  const select = (index) => patch({ cursors: replace(state.cursors, state.stage, clamp(index, rows().length)) })
  const step = (delta) =>
    patch({ cursors: replace(state.cursors, state.stage, clamp(cursor() + delta, rows().length)) })

  const default_for = (object) => {
    const list = actions_for(object, '', actions, options())
    return find_action(list, default_action(object.type)) ?? list[0] ?? null
  }

  const up_row = (parent) =>
    create_object({
      id: `scope:up:${parent?.payload?.path ?? parent?.id ?? ''}`,
      type: 'folder',
      label: '..',
      detail: parent?.label ?? '',
      keywords: ['up', 'parent', 'back'],
      source: 'scope',
      payload: { up: true, path: parent?.payload?.path ?? '' },
    })

  const enter_scope = ({ parent = null, objects: scoped = EMPTY } = {}) => {
    const frame = Object.freeze({ entries: state.entries, query: state.queries[0], cursor: state.cursors[0] })
    const up = up_row(parent)
    return patch({
      entries: Object.freeze([...(up === null ? EMPTY : [up]), ...scoped]),
      scope: Object.freeze([...state.scope, frame]),
      stage: 0,
      object: null,
      action: null,
      form: null,
      queries: BLANK_QUERIES,
      cursors: BLANK_CURSORS,
    })
  }

  const pop_scope = () => {
    const frame = state.scope[state.scope.length - 1]
    if (frame === undefined) return false
    return patch({
      entries: frame.entries,
      scope: Object.freeze(state.scope.slice(0, -1)),
      stage: 0,
      object: null,
      action: null,
      form: null,
      queries: replace(BLANK_QUERIES, 0, frame.query),
      cursors: replace(BLANK_CURSORS, 0, frame.cursor),
    })
  }

  const open_form = (object, action) => patch({ object, action, stage: 1, form: form_of(action) })

  const advance = () => {
    if (state.stage === 0) {
      const object = current()
      return object === null ? false : move_to(1, { object })
    }
    if (state.stage === 1) {
      const action = current()
      if (action === null) return false
      if (has_fields(action)) return open_form(state.object, action)
      return action.indirect === null ? move_to(0, { object: null, action: null }) : move_to(2, { action })
    }
    return move_to(0, { object: null, action: null })
  }

  const retreat = () => {
    if (state.stage === 2) {
      const list = actions_for(state.object, state.queries[1], actions, options())
      const action = state.form?.action ?? null
      return patch({ action, stage: 1, cursors: replace(state.cursors, 1, index_of(list, state.action)) })
    }
    if (state.stage === 1) return move_to(0, { object: null, action: null })
    return false
  }

  const backspace = () => {
    const text = state.queries[state.stage]
    if (text !== '') return set_query(text.slice(0, -1))
    if (state.stage === 0 && state.scope.length > 0) return pop_scope()
    return retreat()
  }

  const complete = (object, action, indirect) => {
    if (usage !== null) {
      usage.bump(`object:${object.id}`)
      usage.bump(`action:${action.id}`)
      usage.bump(command_key({ object, action, indirect }))
    }
    const fields = state.form !== null && state.form.action === action ? collected(state.form) : null
    return { changed: true, effect: Object.freeze({ type: 'run', object, action, indirect, fields }) }
  }

  const start_action = (object, action) => {
    // A collection is its contents: `Run Collection` descends into it instead of
    // handing an exec a callback the launcher never has.
    if (action.id === 'collection-run') return { changed: false, effect: Object.freeze({ type: 'browse', object }) }
    if (has_fields(action)) return act(() => open_form(object, action))
    if (action.indirect !== null) return act(() => move_to(2, { object, action }))
    return complete(object, action, null)
  }

  const run_object = () => {
    const object = current()
    if (object === null) return the_none
    if (is_up(object)) return act(pop_scope)
    if (browsable(object)) return { changed: false, effect: Object.freeze({ type: 'browse', object }) }
    const action = default_for(object)
    return action === null ? the_none : start_action(object, action)
  }

  const run_action = () => {
    const action = current()
    return action === null ? the_none : start_action(state.object, action)
  }

  const run_indirect = () => {
    const indirect = current()
    return indirect === null ? the_none : complete(state.object, state.action, indirect)
  }

  const run = () => (state.stage === 0 ? run_object() : state.stage === 1 ? run_action() : run_indirect())

  const set_value = (value) =>
    patch({ form: Object.freeze({ ...state.form, values: replace(state.form.values, state.form.index, value) }) })

  const move_field = (index) =>
    patch({ form: Object.freeze({ ...state.form, index: clamp(index, fields_of(state.form.action).length) }) })

  const cancel_form = () => patch({ form: null, stage: 1 })

  const submit_form = () => {
    const action = state.form.action
    if (action.indirect === null) return complete(state.object, action, null)
    patch({ action, stage: 2, cursors: replace(state.cursors, 2, 0) })
    return { changed: true, effect: null }
  }

  const form_key = (event) => {
    const form = state.form
    const last = Math.max(0, fields_of(form.action).length - 1)
    switch (event.type) {
      case 'query':
        return act(() => set_value(String(event.text ?? '')))
      case 'append':
        return act(() => set_value(`${form.values[form.index] ?? ''}${String(event.text ?? '')}`))
      case 'backspace': {
        const text = form.values[form.index] ?? ''
        if (text !== '') return act(() => set_value(text.slice(0, -1)))
        return form.index === 0 ? act(cancel_form) : act(() => move_field(form.index - 1))
      }
      case 'step':
        return act(() => move_field(form.index + (Number(event.delta) || 0)))
      case 'select':
        return act(() => move_field(Number(event.index) || 0))
      case 'next':
        return act(() => move_field(form.index + 1))
      case 'prev':
        return form.index > 0 ? act(() => move_field(form.index - 1)) : act(cancel_form)
      case 'run':
        return form.index < last ? act(() => move_field(form.index + 1)) : submit_form()
      case 'dismiss':
        return act(cancel_form)
      default:
        return the_none
    }
  }

  const hint_of = (object) => {
    const known = hints.get(object)
    if (known !== undefined) return known
    const list = actions_for(object, '', actions, options())
    const found = find_action(list, default_action(object.type))
    const label = found?.label ?? list[0]?.label ?? ''
    if (found !== null) hints.set(object, label)
    return label
  }
  const action_hint = (action) => (action.indirect === null ? '' : `with ${indirect_name(action.indirect)}`)

  const hints_for = (list) => {
    if (state.stage === 0) return list.map(hint_of)
    if (state.stage === 1) return list.map(action_hint)
    return list.map((object) => object.type ?? '')
  }

  const form_model = (form) =>
    Object.freeze({
      action: form.action.id,
      index: form.index,
      fields: Object.freeze(
        fields_of(form.action).map((field, at) =>
          Object.freeze({
            label: field_label(field, at),
            secret: field_secret(field),
            value: form.values[at] ?? '',
            active: at === form.index,
          }),
        ),
      ),
    })

  const chosen_of = (stage) => {
    if (stage === 0) return state.object?.label ?? ''
    if (stage === 1) return state.action?.label ?? ''
    return ''
  }

  const pane = (stage, row_limit) => {
    const active = stage === state.stage
    const all = active ? rows() : EMPTY
    const limit = Math.min(all.length, row_limit)
    const list = limit === all.length ? all : all.slice(0, limit)
    const forming = stage === 1 && state.form !== null
    return Object.freeze({
      role: STAGES[stage],
      open: true,
      pending: stage > state.stage,
      active,
      query: state.queries[stage],
      cursor: active ? clamp(state.cursors[stage], all.length) : 0,
      chosen: chosen_of(stage),
      rows: active && !forming ? row_models(list, hints_for(list)) : EMPTY,
      form: forming ? form_model(state.form) : null,
    })
  }

  const view = (options_view = {}) => {
    const requested = Number(options_view.row_limit)
    const row_limit = Number.isFinite(requested) && requested >= 0 ? Math.floor(requested) : Infinity
    return Object.freeze({
      title: 'dominux launcher',
      subtitle: `${base.length} objects · ${actions.length} actions`,
      stage: state.stage,
      scope: state.scope.length,
      panes: Object.freeze([0, 1, 2].map((stage) => pane(stage, row_limit))),
    })
  }

  const key = (event = {}) => {
    if (state.form !== null && state.stage === 1) return form_key(event)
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
    enter_scope,
    pop_scope,
    reset: () => patch({ ...INITIAL, entries: base }),
    get stage() {
      return state.stage
    },
  })
}

import { create_settings_dialog, dialog_key, dialog_view } from './dialog.js'
import { ANY, create_object, default_action, find_action } from './model.js'
import { actions_for, indirects_for, objects_for, row_models } from './results.js'
const STAGES = Object.freeze(['object', 'action', 'indirect']), EMPTY = Object.freeze([])
const BLANK_QUERIES = Object.freeze(['', '', '']), BLANK_CURSORS = Object.freeze([0, 0, 0])
const BROWSE_TYPES = Object.freeze(['folder', 'collection']), the_none = Object.freeze({ changed: false, effect: null })
const INITIAL = Object.freeze({
  stage: 0,
  queries: BLANK_QUERIES,
  cursors: BLANK_CURSORS,
  entries: EMPTY,
  scope: EMPTY,
  object: null,
  action: null,
  form: null,
  dialog: null,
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
const indirect_name = (
  indirect,
) => (indirect === ANY ? 'anything' : Array.isArray(indirect) ? indirect.join(' / ') : String(indirect ?? ''))
const command_key = ({ object, action, indirect }) =>
  `command:${object.id}|${action.id}|${indirect === null ? '' : indirect.id}`
export const create_command = (input = {}) => {
  const {
    objects = EMPTY,
    actions: initial_actions = EMPTY,
    usage: initial_usage = null,
    settings: initial_settings = null,
    clock = () => Date.now(),
  } = input
  let base = Object.freeze([...objects]), actions = initial_actions, usage = initial_usage, settings = initial_settings
  let hints = new WeakMap(), state = Object.freeze({ ...INITIAL, entries: base }), ranked = null
  const options = () => ({ usage, now: Number(clock()) || 0 })
  const rank_rows = (current) =>
    current.stage === 1
      ? actions_for(current.object, current.queries[1], actions, options())
      : current.stage === 2
      ? indirects_for(current.action, current.queries[2], base, options())
      : objects_for(current.queries[0], current.entries, options())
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
  const select_row = (index) => patch({ cursors: replace(state.cursors, state.stage, clamp(index, rows().length)) })
  const step_row = (delta) =>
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
    const frame = Object.freeze({ entries: state.entries, query: state.queries[0], cursor: state.cursors[0] }),
      up = up_row(parent)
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
      return patch({
        action: state.form?.action ?? null,
        stage: 1,
        cursors: replace(state.cursors, 1, index_of(list, state.action)),
      })
    }
    return state.stage === 1 ? move_to(0, { object: null, action: null }) : false
  }
  const backspace = () => {
    const text = state.queries[state.stage]
    if (text !== '') return set_query(text.slice(0, -1))
    if (state.stage === 0 && state.scope.length > 0) return pop_scope()
    return retreat()
  }
  const bump_usage = (object, action, indirect) => {
    if (usage === null) return
    usage.bump(`object:${object.id}`)
    usage.bump(`action:${action.id}`)
    usage.bump(command_key({ object, action, indirect }))
  }
  const complete = (object, action, indirect) => {
    bump_usage(object, action, indirect)
    const fields = state.form !== null && state.form.action === action ? collected(state.form) : null
    return { changed: true, effect: Object.freeze({ type: 'run', object, action, indirect, fields }) }
  }
  const control_of = (object, action) =>
    action.id === 'invoke' && object?.type === 'action' ? String(object.payload?.command ?? '') : ''
  const start_control = (object, action, command) => {
    bump_usage(object, action, null)
    if (command === 'settings' && settings !== null) {
      const dialog = create_settings_dialog({ config: settings.config, plugins: settings.plugins ?? [] })
      return act(() => patch({ dialog, form: null }))
    }
    return { changed: false, effect: Object.freeze({ type: 'control', command, object, action }) }
  }
  const start_action = (object, action) => {
    const command = control_of(object, action)
    if (command !== '') return start_control(object, action, command)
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
    const form = state.form, last = Math.max(0, fields_of(form.action).length - 1)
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
    const list = actions_for(object, '', actions, options()),
      found = find_action(list, default_action(object.type)),
      label = found?.label ?? list[0]?.label ?? ''
    if (found !== null) hints.set(object, label)
    return label
  }
  const action_hint = (action) => (action.indirect === null ? '' : `with ${indirect_name(action.indirect)}`)
  const hints_for = (
    list,
  ) => (state.stage === 0
    ? list.map(hint_of)
    : state.stage === 1
    ? list.map(action_hint)
    : list.map((object) => object.type ?? ''))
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
          })
        ),
      ),
    })
  const chosen_of = (stage) => (stage === 0 ? state.object?.label ?? '' : stage === 1 ? state.action?.label ?? '' : '')
  const preview_action = () => {
    if (state.stage === 2) return state.action
    if (state.stage === 1) return current()
    const object = current()
    return object === null || object === undefined ? null : default_for(object)
  }
  const shows_indirect = () => {
    const action = preview_action()
    return action !== null && action !== undefined && action.indirect !== null
  }
  const window_of = (count, cursor, limit) =>
    limit <= 0 || !Number.isFinite(limit) || count <= limit
      ? 0
      : Math.max(0, Math.min(cursor - limit + 1, count - limit))
  const pane = (stage, row_limit) => {
    const active = stage === state.stage, all = active ? rows() : EMPTY, limit = Math.min(all.length, row_limit)
    const cursor = active ? clamp(state.cursors[stage], all.length) : 0,
      offset = window_of(all.length, cursor, row_limit),
      list = all.slice(offset, offset + limit), forming = stage === 1 && state.form !== null
    return Object.freeze({
      role: STAGES[stage],
      open: STAGES[stage] === 'indirect' ? shows_indirect() : true,
      pending: stage > state.stage,
      active, query: state.queries[stage],
      cursor, offset,
      chosen: chosen_of(stage),
      total: all.length,
      rows: active && !forming ? row_models(list, hints_for(list)) : EMPTY,
      form: forming ? form_model(state.form) : null,
    })
  }
  const view = (options_view = {}) => {
    const requested = Number(options_view.row_limit),
      limit = Number.isFinite(requested) && requested >= 0 ? Math.floor(requested) : Infinity,
      configured = Number(settings?.config?.maxRows),
      row_limit = Number.isFinite(configured) && configured > 0 ? Math.min(limit, configured) : limit
    return Object.freeze({
      title: 'dominux launcher',
      subtitle: `${base.length} objects · ${actions.length} actions`,
      stage: state.stage,
      scope: state.scope.length,
      panes: Object.freeze([0, 1, 2].map((stage) => pane(stage, row_limit))),
      dialog: dialog_view(state.dialog),
    })
  }
  const dialog_event = (event) => {
    const outcome = dialog_key(state.dialog, event)
    if (outcome.effect !== null) {
      patch({ dialog: null })
      return { changed: true, effect: outcome.effect }
    }
    if (!outcome.changed) return the_none
    return act(() => patch({ dialog: outcome.state }))
  }
  const open_settings = () => {
    if (settings === null) return false
    const dialog = create_settings_dialog({ config: settings.config, plugins: settings.plugins ?? [] })
    return patch({ dialog })
  }
  const focus_objects = (list) =>
    patch({
      entries: Object.freeze([...list]),
      scope: EMPTY,
      stage: 0,
      queries: BLANK_QUERIES,
      cursors: BLANK_CURSORS,
      object: null,
      action: null,
      form: null,
      dialog: null,
    })
  const inherit = (next = {}) => {
    if (Array.isArray(next.objects)) {
      base = Object.freeze([...next.objects])
      if (state.scope.length === 0) state = Object.freeze({ ...state, entries: base })
    }
    if (next.actions !== undefined) actions = next.actions
    if (next.settings !== undefined) settings = next.settings
    if (next.usage !== undefined) usage = next.usage
    hints = new WeakMap()
    ranked = null
    return true
  }
  const source = () => Object.freeze({ objects: base, actions, usage, settings })
  const key = (event = {}) => {
    if (event.type === 'toggle') return { changed: false, effect: Object.freeze({ type: 'close' }) }
    if (state.dialog !== null) return dialog_event(event)
    if (state.form !== null && state.stage === 1) return form_key(event)
    switch (event.type) {
      case 'query':
        return act(() => set_query(event.text))
      case 'append':
        return act(() => set_query(state.queries[state.stage] + String(event.text ?? '')))
      case 'step':
        return act(() => step_row(Number(event.delta) || 0))
      case 'select':
        return act(() => select_row(Number(event.index) || 0))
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
    open_settings,
    focus_objects,
    inherit,
    source,
    reset: () => patch({ ...INITIAL, entries: base }),
    get stage() {
      return state.stage
    },
  })
}

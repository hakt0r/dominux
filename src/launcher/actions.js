// actions — the verb set a query offers. Generic verbs are shared by type; a
// .desktop file's own actions are bound to that one object and carry an Exec.

import { create_action } from './model.js'

const GENERIC = Object.freeze([
  { id: 'open', label: 'Open', types: ['application', 'file', 'folder'] },
  { id: 'open-with', label: 'Open With', types: ['file', 'folder'], indirect: 'application' },
  { id: 'run', label: 'Run', types: ['command'] },
  { id: 'run-in-terminal', label: 'Run in Terminal', types: ['command'] },
  { id: 'ssh', label: 'SSH', types: ['host'], indirect: 'command' },
  { id: 'reveal', label: 'Reveal', types: ['file', 'folder'] },
])

const dropped = (action) => action === null

export const GENERIC_ACTIONS = Object.freeze(GENERIC.map(create_action).filter((action) => !dropped(action)))

export const desktop_actions = (object) => {
  const declared = object?.type === 'application' ? object.payload?.actions ?? [] : []
  return declared
    .map((action) =>
      create_action({
        id: `desktop:${object.id}:${action.id}`,
        label: action.label,
        types: ['application'],
        object: object.id,
        exec: action.exec,
      }),
    )
    .filter((action) => !dropped(action))
}

export const actions_for_objects = (objects = []) =>
  Object.freeze([...GENERIC_ACTIONS, ...objects.flatMap(desktop_actions)])

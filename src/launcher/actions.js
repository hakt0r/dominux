// actions — the verb set a query offers. Generic verbs are shared by type; a
// .desktop file's own actions are bound to that one object and carry an Exec.

import { create_action } from './model.js'

const media_kind = (object) => String(object?.payload?.media ?? '')
const playable = (object) => ['video', 'audio'].includes(media_kind(object))
const viewable = (object) => ['image', 'document'].includes(media_kind(object))
const EDITABLE = /^(?:text\/|application\/(?:msword|rtf|vnd\.ms-excel|vnd\.ms-powerpoint|vnd\.oasis\.opendocument\.(?:text|spreadsheet|presentation)))/
const editable = (object) => EDITABLE.test(String(object?.payload?.mime ?? ''))

const GENERIC = Object.freeze([
  { id: 'open', label: 'Open', types: ['application', 'file', 'folder', 'media'] },
  { id: 'open-with', label: 'Open With', types: ['file', 'media'], indirect: 'application' },
  { id: 'run', label: 'Run', types: ['command'] },
  { id: 'run-in-terminal', label: 'Run in Terminal', types: ['command'] },
  { id: 'ssh', label: 'SSH', types: ['host'], indirect: 'command' },
  { id: 'reveal', label: 'Reveal', types: ['file', 'folder', 'media'] },
  { id: 'play', label: 'Play', types: ['media'], when: playable },
  { id: 'view', label: 'View', types: ['file', 'media'], when: viewable },
  { id: 'edit', label: 'Edit', types: ['file', 'media'], when: editable },
  { id: 'copy', label: 'Copy', types: ['file', 'folder', 'media'], indirect: 'folder' },
  { id: 'move', label: 'Move', types: ['file', 'folder', 'media'], indirect: 'folder' },
  { id: 'rename', label: 'Rename', types: ['file', 'folder', 'media'], fields: [{ name: 'name', label: 'New name' }] },
  { id: 'duplicate', label: 'Duplicate', types: ['file', 'folder', 'media'] },
  { id: 'trash', label: 'Trash', types: ['file', 'folder', 'media'] },
  { id: 'compress', label: 'Compress', types: ['file', 'folder', 'media'] },
  { id: 'collection-run', label: 'Run Collection', types: ['collection'] },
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

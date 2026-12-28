import { create_action } from './model.js'
const media_kind = (object) => String(object?.payload?.media ?? '')
const EDITABLE =
  /^(?:text\/|application\/(?:msword|rtf|vnd\.ms-excel|vnd\.ms-powerpoint|vnd\.oasis\.opendocument\.(?:text|spreadsheet|presentation)))/
const FILES = ['file', 'folder', 'media']
const GENERIC = Object.freeze([
  { id: 'open', label: 'Open', types: ['application', ...FILES] },
  { id: 'open-with', label: 'Open With', types: ['file', 'media'], indirect: 'application' },
  { id: 'run', label: 'Run', types: ['command'] },
  { id: 'run-in-terminal', label: 'Run in Terminal', types: ['command'] },
  { id: 'ssh', label: 'SSH', types: ['host'], indirect: 'command' },
  { id: 'reveal', label: 'Reveal', types: FILES },
  {
    id: 'play',
    label: 'Play',
    types: ['media'],
    when: (object) => ['video', 'audio'].includes(media_kind(object)),
  },
  {
    id: 'view',
    label: 'View',
    types: ['file', 'media'],
    when: (object) => ['image', 'document'].includes(media_kind(object)),
  },
  {
    id: 'edit',
    label: 'Edit',
    types: ['file', 'media'],
    when: (object) => EDITABLE.test(String(object?.payload?.mime ?? '')),
  },
  { id: 'copy', label: 'Copy', types: FILES, indirect: 'folder' },
  { id: 'move', label: 'Move', types: FILES, indirect: 'folder' },
  { id: 'rename', label: 'Rename', types: FILES, fields: [{ name: 'name', label: 'New name' }] },
  { id: 'duplicate', label: 'Duplicate', types: FILES },
  { id: 'trash', label: 'Trash', types: FILES },
  { id: 'compress', label: 'Compress', types: FILES },
  { id: 'collection-run', label: 'Run Collection', types: ['collection'] },
])
export const GENERIC_ACTIONS = Object.freeze(GENERIC.map(create_action).filter((action) => action !== null))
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
      })
    )
    .filter((action) => action !== null)
}
export const actions_for_objects = (objects = []) =>
  Object.freeze([...GENERIC_ACTIONS, ...objects.flatMap(desktop_actions)])

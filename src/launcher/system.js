import { create_object } from './model.js'
const CONTROL = Object.freeze([
  {
    id: 'launcher:settings',
    label: 'Launcher Settings',
    detail: 'Sources, catalog, plugins and launcher.json',
    command: 'settings',
    keywords: ['preferences', 'config', 'options', 'dialog'],
  },
  {
    id: 'launcher:reindex',
    label: 'Rebuild Catalog',
    detail: 'Rescan every source in the background',
    command: 'reindex',
    keywords: ['refresh', 'rescan', 'index', 'catalog'],
  },
  {
    id: 'launcher:reload',
    label: 'Reload Configuration',
    detail: 'Re-read launcher.json and the plugins',
    command: 'reload',
    keywords: ['config', 'plugins'],
  },
  {
    id: 'launcher:usage-reset',
    label: 'Reset Learned Ranking',
    detail: 'Forget the picked-object weights',
    command: 'usage-reset',
    keywords: ['frecency', 'history', 'usage', 'reset'],
  },
  {
    id: 'launcher:quit',
    label: 'Quit Launcher',
    detail: 'Stop the resident launcher',
    command: 'quit',
    keywords: ['exit', 'stop', 'daemon'],
  },
])
const control_object = (entry) =>
  create_object({
    id: entry.id,
    type: 'action',
    label: entry.label,
    detail: entry.detail,
    keywords: entry.keywords,
    source: 'system',
    payload: Object.freeze({ command: entry.command }),
  })
export const system_objects = () => CONTROL.map(control_object).filter((object) => object !== null)
export const scan_system = async () => system_objects()

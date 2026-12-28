import { chmod, readFile, remove, rename, writeFile } from 'rt:io'
import { the_error, the_null } from '../async.js'
export const STATE_VERSION = 1,
  ACTIVE_STATES = Object.freeze(['inactive', 'activating', 'active', 'deactivating', 'failed'])
const resolve = (value, fallback) => (value === undefined ? fallback : value)
export const unit_record = (definition, options = {}) => {
  const pick = (key, fallback) => resolve(options[key], fallback)
  return {
    name: definition.name,
    description: definition.description ?? definition.name,
    scope: definition.scope,
    manager: pick('manager', 'session'),
    active: pick('active', 'inactive'),
    sub: pick('sub', 'dead'),
    pid: pick('pid', null),
    mainPid: pick('mainPid', options.pid ?? null),
    since: pick('since', null),
    readyAt: pick('readyAt', null),
    exitCode: pick('exitCode', null),
    exitSignal: pick('exitSignal', null),
    restarts: pick('restarts', 0),
    lastError: pick('lastError', null),
    crashLoop: pick('crashLoop', false),
    status: pick('status', null),
    ready: pick('ready', false),
    healthy: pick('healthy', null),
    sockets: pick('sockets', (definition.sockets ?? []).map((socket) => socket.name)),
    unitPath: pick('unitPath', null),
  }
}
export const serialize_services = ({ session = null, manager = 'session', records = {}, now = Date.now() }) => ({
  version: STATE_VERSION,
  session,
  manager,
  updatedAt: new Date(now).toISOString(),
  units: Object.fromEntries(Object.entries(records).map(([name, record]) => [name, { ...record }])),
})
export const parse_services = (text) => {
  if (typeof text !== 'string') return null
  return Promise.resolve()
    .then(() => JSON.parse(text))
    .then((doc) => (doc && typeof doc === 'object' && typeof doc.units === 'object' ? doc : null), the_null)
}
export const read_services = async (path) => {
  const text = await readFile(path, { encoding: 'utf8' }).catch(the_null)
  return text === null ? null : parse_services(text)
}
export const write_services = async (path, doc) => {
  const temporary = `${path}.tmp-${Date.now()}`
  const written = await writeFile(temporary, JSON.stringify(doc, null, 2) + '\n').then(() => true, the_error)
  if (written instanceof Error) return written
  const guarded = await chmod(temporary, 0o600).then(() => true, the_error)
  if (guarded instanceof Error) {
    await remove(temporary).catch(the_error)
    return guarded
  }
  const moved = await rename(temporary, path).then(() => true, the_error)
  if (moved instanceof Error) {
    await remove(temporary).catch(the_error)
    return moved
  }
  return null
}

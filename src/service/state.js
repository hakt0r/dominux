import { readFile, writeFile, chmod, rename, remove } from 'rt:io'

export const STATE_VERSION = 1
export const ACTIVE_STATES = Object.freeze(['inactive', 'activating', 'active', 'deactivating', 'failed'])

const the_error = (error) => error
const the_null = () => null

const seconds_of = (now) => (typeof now === 'number' ? Math.floor(now / 1000) : Math.floor(Date.now() / 1000))

export const unit_record = (definition, options = {}) => ({
  name: definition.name,
  description: definition.description ?? definition.name,
  scope: definition.scope,
  manager: options.manager ?? 'session',
  active: options.active ?? 'inactive',
  sub: options.sub ?? 'dead',
  pid: options.pid ?? null,
  mainPid: options.mainPid ?? options.pid ?? null,
  since: options.since ?? null,
  readyAt: options.readyAt ?? null,
  exitCode: options.exitCode ?? null,
  exitSignal: options.exitSignal ?? null,
  restarts: options.restarts ?? 0,
  lastError: options.lastError ?? null,
  crashLoop: options.crashLoop ?? false,
  status: options.status ?? null,
  ready: options.ready ?? false,
  healthy: options.healthy ?? null,
  sockets: options.sockets ?? (definition.sockets ?? []).map((socket) => socket.name),
  unitPath: options.unitPath ?? null,
})

export const serialize_services = ({ session = null, manager = 'session', records = {}, now = Date.now() }) => ({
  version: STATE_VERSION,
  session,
  manager,
  updatedAt: new Date(now).toISOString(),
  units: Object.fromEntries(
    Object.entries(records).map(([name, record]) => [name, { ...record }]),
  ),
})

export const parse_services = (text) => {
  if (typeof text !== 'string') return null
  return Promise.resolve()
    .then(() => JSON.parse(text))
    .then((doc) => (doc && typeof doc === 'object' && typeof doc.units === 'object' ? doc : null), the_null)
}

export const read_services = async (path) => {
  const text = await readFile(path, { encoding: 'utf8' }).catch(the_null)
  if (text === null) return null
  return parse_services(text)
}

export const write_services = async (path, doc) => {
  const temporary = `${path}.tmp-${Date.now()}`
  const text = JSON.stringify(doc, null, 2) + '\n'
  const written = await writeFile(temporary, text).then(() => true, the_error)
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



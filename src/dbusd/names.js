import { DRIVER_NAME } from './errors.js'

export const NAME_FLAGS = Object.freeze({
  ALLOW_REPLACEMENT: 1,
  REPLACE_EXISTING: 2,
  DO_NOT_QUEUE: 4,
})

export const REQUEST_REPLY = Object.freeze({
  PRIMARY_OWNER: 1,
  IN_QUEUE: 2,
  EXISTS: 3,
  ALREADY_OWNER: 4,
})

export const RELEASE_REPLY = Object.freeze({
  RELEASED: 1,
  NON_EXISTENT: 2,
  NOT_OWNER: 3,
})

const emit = (signals, key, ...args) => {
  const handler = signals[key]
  if (typeof handler === 'function') handler(...args)
}

const owner_changed = (signals, name, old_owner, new_owner) =>
  emit(signals, 'owner_changed', name, old_owner, new_owner)

const acquired = (signals, conn, name) => emit(signals, 'acquired', conn, name)

const lost = (signals, conn, name) => emit(signals, 'lost', conn, name)

const queue_index = (service, conn) => service.queue.findIndex((entry) => entry.conn === conn)

const queue_remove = (service, conn) => {
  const index = queue_index(service, conn)
  if (index >= 0) service.queue.splice(index, 1)
  return index >= 0
}

const promote = (services, signals, name, service, old_owner, old_unique) => {
  const next = service.queue.shift()
  if (next === undefined) {
    owner_changed(signals, name, old_unique, '')
    services.delete(name)
    return
  }
  service.owner = next.conn
  service.owner_flags = next.flags
  next.conn.owned_names.add(name)
  owner_changed(signals, name, old_unique, next.conn.unique_name)
  acquired(signals, next.conn, name)
}

const release_service_owner = (services, signals, name, service) => {
  const old_owner = service.owner
  old_owner.owned_names.delete(name)
  lost(signals, old_owner, name)
  promote(services, signals, name, service, old_owner, old_owner.unique_name)
}

export const create_names = (options = {}) => {
  const signals = options.signals ?? {}
  const services = new Map()
  const uniques = new Map()
  let next_unique = 1

  const bind_unique = (conn) => {
    if (conn.unique_name !== null && conn.unique_name !== undefined) return conn.unique_name
    const name = `:1.${next_unique}`
    next_unique += 1
    conn.unique_name = name
    uniques.set(name, conn)
    return name
  }

  const resolve_connection = (name) => {
    if (typeof name !== 'string') return null
    if (name === DRIVER_NAME) return null
    if (uniques.has(name)) return uniques.get(name)
    const service = services.get(name)
    return service?.owner ?? null
  }

  const owner_of = (name) => {
    if (typeof name !== 'string') return null
    if (name === DRIVER_NAME) return DRIVER_NAME
    return resolve_connection(name)?.unique_name ?? null
  }

  const has_owner = (name) => {
    if (typeof name !== 'string') return false
    if (name === DRIVER_NAME) return true
    if (uniques.has(name)) return true
    return services.get(name)?.owner != null
  }

  const request_name = (conn, name, flags = 0) => {
    const allow_replacement = (flags & NAME_FLAGS.ALLOW_REPLACEMENT) !== 0
    const replace_existing = (flags & NAME_FLAGS.REPLACE_EXISTING) !== 0
    const do_not_queue = (flags & NAME_FLAGS.DO_NOT_QUEUE) !== 0
    let service = services.get(name)
    if (service === undefined) {
      service = { name, owner: null, owner_flags: 0, queue: [] }
      services.set(name, service)
    }
    if (service.owner === null) {
      service.owner = conn
      service.owner_flags = flags
      conn.owned_names.add(name)
      owner_changed(signals, name, '', conn.unique_name)
      acquired(signals, conn, name)
      return REQUEST_REPLY.PRIMARY_OWNER
    }
    if (service.owner === conn) {
      service.owner_flags = flags
      return REQUEST_REPLY.ALREADY_OWNER
    }
    if (replace_existing && (service.owner_flags & NAME_FLAGS.ALLOW_REPLACEMENT) !== 0) {
      const old_owner = service.owner
      queue_remove(service, conn)
      old_owner.owned_names.delete(name)
      service.queue.unshift({ conn: old_owner, flags: service.owner_flags })
      service.owner = conn
      service.owner_flags = flags
      conn.owned_names.add(name)
      lost(signals, old_owner, name)
      owner_changed(signals, name, old_owner.unique_name, conn.unique_name)
      acquired(signals, conn, name)
      return REQUEST_REPLY.PRIMARY_OWNER
    }
    const position = queue_index(service, conn)
    if (position >= 0) {
      service.queue[position].flags = flags
      return REQUEST_REPLY.IN_QUEUE
    }
    if (do_not_queue) return REQUEST_REPLY.EXISTS
    service.queue.push({ conn, flags })
    return REQUEST_REPLY.IN_QUEUE
  }

  const release_name = (conn, name) => {
    const service = services.get(name)
    if (service === undefined) return RELEASE_REPLY.NON_EXISTENT
    if (service.owner === conn) {
      release_service_owner(services, signals, name, service)
      return RELEASE_REPLY.RELEASED
    }
    queue_remove(service, conn)
    return RELEASE_REPLY.NOT_OWNER
  }

  const release_connection = (conn) => {
    const names = [...conn.owned_names]
    for (const name of names) {
      const service = services.get(name)
      if (service === undefined) continue
      if (service.owner === conn) release_service_owner(services, signals, name, service)
      else conn.owned_names.delete(name)
    }
    for (const service of services.values()) queue_remove(service, conn)
    const unique = conn.unique_name
    if (unique === null || unique === undefined) return
    if (uniques.get(unique) !== conn) return
    uniques.delete(unique)
    lost(signals, conn, unique)
    owner_changed(signals, unique, unique, '')
  }

  const list_queued_owners = (name) => {
    const service = services.get(name)
    if (service === undefined || service.owner === null) return null
    return [service.owner.unique_name, ...service.queue.map((entry) => entry.conn.unique_name)]
  }

  const list_names = () => {
    const well_known = [...services.values()]
      .filter((service) => service.owner !== null)
      .map((service) => service.name)
      .sort()
    return [DRIVER_NAME, ...uniques.keys(), ...well_known]
  }

  return {
    bind_unique,
    resolve_connection,
    owner_of,
    has_owner,
    request_name,
    release_name,
    release_connection,
    list_names,
    list_queued_owners,
    get unique_count() {
      return uniques.size
    },
    get service_count() {
      return services.size
    },
  }
}

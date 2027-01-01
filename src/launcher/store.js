import { fileSignal } from 'rt:io'
import { timeSignal } from 'rt:os'
import { batch, effect, signal } from 'rt:signals'
import { CACHE_TTL_MS, read_catalog_cache, write_catalog_cache } from './cache.js'
import { build_catalog } from './catalog.js'
import { normalize_config } from './config.js'
import { parse_json } from './json.js'
import { DEFAULT_SCANNERS, load_catalog } from './load.js'
import { the_error } from '../async.js'
const IDLE = Object.freeze({ phase: 'empty', fresh: false, scanning: false, at: null, objects: 0, error: null })
const EMPTY = Object.freeze([])
const status_of = (phase, fields = {}) => Object.freeze({ ...IDLE, ...fields, phase })
const shape_of = (config, scanners, fingerprint) =>
  JSON.stringify({
    sources: config.sources,
    desktopEnv: config.desktopEnv,
    files: config.files,
    mediaDirs: config.mediaDirs,
    plugins: config.plugins,
    fingerprint,
    scanners: Object.keys(scanners ?? {}).sort(),
  })
const signal_open = (open, path) => {
  try {
    return open(path, { encoding: 'utf8' })
  } catch {
    return null
  }
}
export const watch_file = (path, onChange, { open = fileSignal } = {}) => {
  const source = signal_open(open, path)
  if (source === null) return null
  let first = true
  try {
    const stop = effect(() => {
      const value = source.value
      if (first) {
        first = false
        return
      }
      onChange(value)
    })
    return () => {
      if (typeof stop === 'function') stop()
      if (typeof source.dispose === 'function') source.dispose()
    }
  } catch {
    if (typeof source.dispose === 'function') source.dispose()
    return null
  }
}
export const create_catalog_store = (
  {
    config = normalize_config({}),
    cache_path = null,
    scanners = DEFAULT_SCANNERS,
    actions = EMPTY,
    fingerprint = null,
    now = Date.now,
    ttl = CACHE_TTL_MS,
    read,
    write,
    make,
    load = load_catalog,
    normalize = normalize_config,
    interval_ms = 0,
    timer = timeSignal,
  } = {},
) => {
  const catalog = signal(build_catalog([], actions)),
    status = signal(IDLE),
    config_signal = signal(config)
  let current_config = config, current_scanners = scanners, current_actions = actions
  let current_fingerprint = fingerprint, current_shape = shape_of(config, scanners, fingerprint)
  let version = 0, running = null, rerun = false, disposed = false, fresh = false, expires = 0, at = null
  let stop_timer = null, stop_watch = null
  const publish = (next, next_status, next_config = null) =>
    batch(() => {
      catalog.value = next
      status.value = next_status
      if (next_config !== null) config_signal.value = next_config
    })
  const read_snapshot = async (cfg) => {
    if (cache_path === null) return null
    const options = { config: cfg, now, read, fingerprint: current_fingerprint }
    const fresh_objects = await read_catalog_cache(cache_path, { ...options, ttl })
    if (fresh_objects !== null) return { objects: fresh_objects, fresh: true }
    const stale = await read_catalog_cache(cache_path, { ...options, ttl: Number.POSITIVE_INFINITY })
    return stale === null ? null : { objects: stale, fresh: false }
  }
  const scan_now = async (token, cfg, scan_scanners, scan_actions, scan_fingerprint) => {
    const began = now()
    batch(() => {
      status.value = status_of(catalog.peek().objects.length === 0 ? 'scanning' : 'cache', {
        ...status.peek(),
        scanning: true,
        error: null,
      })
    })
    const scanned = await Promise.resolve().then(() => load(cfg, scan_scanners, scan_actions)).catch(the_error)
    if (scanned instanceof Error) {
      if (token === version && !disposed) {
        batch(() => {
          status.value = status_of('error', { ...status.peek(), scanning: false, error: scanned.message })
        })
      }
      return catalog.peek()
    }
    if (disposed) return catalog.peek()
    if (token !== version) {
      rerun = true
      return catalog.peek()
    }
    fresh = true
    at = now()
    expires = at + ttl
    publish(scanned, status_of('ready', { fresh: true, scanning: false, at, objects: scanned.objects.length }))
    if (cache_path !== null) {
      await write_catalog_cache(cache_path, scanned.objects, {
        config: cfg,
        now,
        write,
        make,
        fingerprint: scan_fingerprint,
      }).catch(the_error)
    }
    return scanned
  }
  const rebuild = ({ force = false } = {}) => {
    if (disposed) return Promise.resolve(catalog.peek())
    if (running !== null) {
      if (force) rerun = true
      return running
    }
    const token = version, cfg = current_config, scan_scanners = current_scanners,
      scan_actions = current_actions, scan_fingerprint = current_fingerprint
    const task = scan_now(token, cfg, scan_scanners, scan_actions, scan_fingerprint)
    const settled = task.finally(() => {
      if (running === settled) running = null
      if (rerun && !disposed) {
        rerun = false
        rebuild({ force: true })
      }
    })
    running = settled
    return settled
  }
  const revalidate = () => {
    if (running !== null) return running
    if (fresh && now() < expires) return Promise.resolve(null)
    return rebuild()
  }
  const update_config = (
    next_config,
    {
      scanners: next_scanners = null,
      actions: next_actions = null,
      fingerprint: next_fingerprint = null,
      rebuild_now = null,
    } = {},
  ) => {
    const next_shape = shape_of(
      next_config,
      next_scanners ?? current_scanners,
      next_fingerprint ?? current_fingerprint,
    )
    const shape_changed = next_shape !== current_shape
    const actions_changed = next_actions !== null && next_actions !== current_actions
    current_config = next_config
    current_scanners = next_scanners ?? current_scanners
    current_fingerprint = next_fingerprint ?? current_fingerprint
    current_actions = next_actions ?? current_actions
    current_shape = next_shape
    version += 1
    if (shape_changed) {
      fresh = false
      expires = 0
    }
    const next_catalog = actions_changed ? build_catalog(catalog.peek().objects, current_actions) : null
    batch(() => {
      if (next_catalog !== null) {
        catalog.value = next_catalog
        status.value = status_of(status.peek().phase, { ...status.peek(), objects: next_catalog.objects.length })
      }
      config_signal.value = next_config
    })
    const must = rebuild_now === true || (rebuild_now === null && shape_changed)
    if (running !== null && must) rerun = true
    return must ? rebuild({ force: shape_changed }) : Promise.resolve(catalog.peek())
  }
  const watch = (path, options = {}) => {
    if (typeof stop_watch === 'function') stop_watch()
    stop_watch = watch_file(
      path,
      (text) => {
        const parsed = text === null || text === undefined || text === '' ? {} : parse_json(text)
        const next = normalize(parsed ?? {})
        update_config(next)
      },
      options,
    )
    return stop_watch
  }
  const start_timer = () => {
    if (interval_ms <= 0 || stop_timer !== null || disposed) return stop_timer
    try {
      const tick = timer(interval_ms)
      const stop = effect(() => {
        const value = tick.value
        if (value === 0) return
        revalidate()
      })
      stop_timer = () => {
        if (typeof stop === 'function') stop()
        if (typeof tick.dispose === 'function') tick.dispose()
      }
    } catch {
      stop_timer = null
    }
    return stop_timer
  }
  const start = async () => {
    const snapshot = await read_snapshot(current_config)
    if (snapshot === null) {
      batch(() => {
        status.value = status_of('empty', { objects: 0 })
      })
    } else {
      fresh = snapshot.fresh
      expires = snapshot.fresh ? now() + ttl : 0
      at = snapshot.fresh ? now() : null
      publish(
        build_catalog(snapshot.objects, current_actions),
        status_of(snapshot.fresh ? 'ready' : 'cache', {
          fresh: snapshot.fresh,
          at,
          objects: snapshot.objects.length,
        }),
      )
    }
    start_timer()
    if (snapshot === null || snapshot.fresh !== true) rebuild()
    return snapshot
  }
  const subscribe = (fn) => effect(() => fn(catalog.value, status.value))
  const dispose = () => {
    disposed = true
    if (typeof stop_timer === 'function') stop_timer()
    if (typeof stop_watch === 'function') stop_watch()
    stop_timer = null
    stop_watch = null
  }
  return {
    catalog,
    status,
    config: config_signal,
    start,
    rebuild,
    revalidate,
    update_config,
    watch,
    start_timer,
    subscribe,
    dispose,
    get fresh() {
      return fresh
    },
    get running() {
      return running
    },
  }
}

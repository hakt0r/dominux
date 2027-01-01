import { noop, the_error } from '../../async.js'
import { create_change_signal, create_provider } from '../provider.js'
import { parse_action } from './actions.js'
import { create_audio_backend } from './backend.js'
import { audio_menu } from './menu.js'
import { next_expansion } from './nav.js'
import { plan_action } from './perform.js'
import { audio_element, empty_state, normalize_state, patch_state, pending_state } from './state.js'
const AUDIO_INTERVAL = 1000
const RECONCILE_MS = 30_000
const RETRY_MS = 30_000
const OVERLAY_TTL_MS = 2000
const CLOSES = Object.freeze(['sink', 'source', 'profile', 'port'])
const matches_patch = (state, patch) => {
  if (patch === null || patch === undefined) return true
  if (patch.type === 'mute' || patch.type === 'volume') {
    const node = state.nodes.find((entry) => entry.id === patch.id) ?? null
    if (node === null) return false
    if (patch.type === 'mute') return node.mute === patch.mute
    return Math.abs(node.volume - patch.volume) < 1e-4 || node.percent === patch.percent
  }
  if (patch.type === 'default') return state[patch.target] === patch.name
  if (patch.type === 'profile') {
    const device = state.devices.find((entry) => entry.id === patch.device) ?? null
    return device !== null && device.profile === patch.profile
  }
  if (patch.type === 'port') {
    const device = state.devices.find((entry) => entry.id === patch.device) ?? null
    if (device === null) return false
    const port = device.ports.find((entry) => entry.direction === patch.direction && entry.active === true) ?? null
    return port !== null && port.index === patch.index
  }
  return true
}
const empty_snapshot = (state) =>
  state.sink === '' && state.source === '' && state.devices.length === 0 && state.nodes.length === 0
const deferred = () => {
  let resolve = noop
  const promise = new Promise((done) => {
    resolve = done
  })
  return { promise, resolve }
}
export const create_audio = ({
  backend = null,
  interval = AUDIO_INTERVAL,
  backend_factory = create_audio_backend,
  ...backend_options
} = {}) => {
  let state = empty_state()
  let failure = ''
  let action_failure = ''
  let client = backend
  let offline = false
  let reconciled = null
  let blocked = 0
  let expanded = ''
  let levels = undefined
  let dirty = false
  let off_backend = null
  let generation = 0
  const signal = create_change_signal()
  const pending = new Map()
  const versions = new Map()
  const committed = new Map()
  const committed_overlays = new Map()
  const volume_queues = new Map()
  const shown = () => action_failure || failure
  const notify = () => {
    signal.notify()
  }
  const mark_dirty = () => {
    dirty = true
    signal.notify()
  }
  const view_state = () => pending_state(state, pending.values())
  const pending_entries = () => [...pending.values()]
  const read_levels = async () => {
    if (client === null || typeof client.readLevels !== 'function') return null
    const value = await client.readLevels().catch(the_error)
    return value instanceof Error ? levels : value
  }
  const adopt_levels = (value) => {
    levels = value === null || value === undefined ? undefined : value
  }
  const apply_overlays = (next, prune) => {
    const now = Date.now()
    let result = next
    for (const [target, overlay] of [...committed_overlays]) {
      if (now - overlay.at > OVERLAY_TTL_MS) {
        committed_overlays.delete(target)
        continue
      }
      if (prune && matches_patch(result, overlay.patch)) {
        committed_overlays.delete(target)
        continue
      }
      result = patch_state(result, overlay.patch)
    }
    return result
  }
  const adopt_snapshot = (raw, pushed = false) => {
    if (raw === null || raw === undefined) return false
    let next = normalize_state(raw)
    if (pushed === true) {
      // A push may have been queued before an optimistic action landed; keep
      // the committed overlay on top until the snapshot confirms it.
      next = apply_overlays(next, false)
      generation += 1
      failure = ''
      offline = false
    }
    state = next
    if (raw.levels !== undefined) adopt_levels(raw.levels)
    return true
  }
  const detach_backend = () => {
    if (off_backend === null) return
    try {
      off_backend()
    } catch {
      // The backend may already have closed its connection.
    }
    off_backend = null
  }
  const watch_backend = (live) => {
    detach_backend()
    if (live === null || live === undefined || typeof live.on_change !== 'function') return
    try {
      off_backend = live.on_change((snapshot) => {
        if (adopt_snapshot(snapshot, true)) mark_dirty()
      })
    } catch {
      off_backend = null
    }
  }
  if (client !== null) watch_backend(client)
  const ensure = async (now) => {
    if (client !== null) return client
    if (now < blocked) return null
    const made = await Promise.resolve().then(() => backend_factory(backend_options)).catch(the_error)
    if (made instanceof Error || made === null || made === undefined) {
      failure = made instanceof Error ? made.message : 'audio: backend unavailable'
      offline = true
      blocked = now + RETRY_MS
      return null
    }
    client = made
    watch_backend(client)
    return client
  }
  const load = async ({ now }) => {
    dirty = false
    const live = await ensure(now)
    if (live === null) return
    if (reconciled === null || now - reconciled >= RECONCILE_MS) {
      reconciled = now
      if (typeof live.reconcile === 'function') {
        // Reconcile is background maintenance; never hold the bar's snapshot
        // load behind an open/reconcile round-trip.
        try {
          const task = live.reconcile()
          if (task !== null && task !== undefined && typeof task.catch === 'function') task.catch(noop)
        } catch {
          // The backend may already be gone.
        }
      }
    }
    // A periodic snapshot must not fight an in-flight action. Pending overlays
    // still win over any push or late snapshot that sneaks in. A snapshot that
    // started before a committed action is stale and must not replace it.
    if (pending.size === 0) {
      const baseline = generation
      const raw = await live.poll().catch(the_error)
      if (generation !== baseline || pending.size > 0) return
      if (raw instanceof Error) {
        failure = raw.message
        offline = true
      } else if (raw !== null && raw !== undefined) {
        const next = normalize_state(raw)
        state = apply_overlays(next, true)
        failure = ''
        offline = false
        if (empty_snapshot(next)) dirty = true
      }
    }
    adopt_levels(await read_levels())
  }
  const next_version = (target) => {
    const next = (versions.get(target) ?? 0) + 1
    versions.set(target, next)
    return next
  }
  const commit_entry = (entry) => {
    if (entry.version < (committed.get(entry.target) ?? 0)) return
    state = patch_state(state, entry.patch)
    committed.set(entry.target, entry.version)
    generation += 1
    committed_overlays.set(entry.target, { generation, at: Date.now(), patch: entry.patch })
  }
  const finalize = (entry, error) => {
    const ok = !(error instanceof Error)
    if (ok) commit_entry(entry)
    const current = pending.get(entry.target)
    const latest = current !== undefined && current.version === entry.version
    if (latest) {
      pending.delete(entry.target)
      action_failure = ok ? '' : error.message
    }
    mark_dirty()
    return ok
  }
  const call_plan = async (entry, live) => {
    let result
    try {
      result = await entry.plan.call(live)
    } catch (reason) {
      result = reason instanceof Error ? reason : new Error(String(reason))
    }
    return result instanceof Error ? result : null
  }
  const run_plan = async (entry) => {
    const live = await ensure(Date.now())
    if (live === null) {
      const error = new Error(failure || 'audio: backend unavailable')
      const ok = finalize(entry, error)
      entry.done.resolve(ok)
      return ok
    }
    const error = await call_plan(entry, live)
    const ok = finalize(entry, error)
    entry.done.resolve(ok)
    return ok
  }
  const pump_volume = async (key) => {
    const queue = volume_queues.get(key)
    if (queue === undefined || queue.busy === true) return
    queue.busy = true
    try {
      while (queue.latest !== null) {
        const entry = queue.latest
        queue.latest = null
        const live = await ensure(Date.now())
        if (live === null) {
          const error = new Error(failure || 'audio: backend unavailable')
          entry.done.resolve(finalize(entry, error))
          continue
        }
        // A newer slider value landed while we were waiting for the backend;
        // drop this unsent value and loop onto the latest desired percent.
        if (queue.latest !== null) {
          entry.done.resolve(true)
          continue
        }
        const error = await call_plan(entry, live)
        entry.done.resolve(finalize(entry, error))
      }
    } finally {
      queue.busy = false
      if (queue.latest === null) volume_queues.delete(key)
    }
  }
  const start_volume = (key, entry) => {
    let queue = volume_queues.get(key)
    if (queue === undefined) {
      queue = { busy: false, latest: null }
      volume_queues.set(key, queue)
    }
    if (queue.latest !== null) queue.latest.done.resolve(true)
    queue.latest = entry
    pump_volume(key).catch(noop)
    return entry.done.promise
  }
  const start_plan = (plan) => {
    const version = next_version(plan.target)
    const entry = {
      target: plan.target,
      version,
      type: plan.type,
      node: plan.node,
      default_kind: plan.default_kind,
      device: plan.device,
      desired: plan.desired,
      patch: plan.patch,
      plan,
      done: deferred(),
    }
    pending.set(plan.target, entry)
    if (plan.coalesce !== undefined) {
      notify()
      return start_volume(plan.coalesce, entry)
    }
    notify()
    run_plan(entry).catch(() => entry.done.resolve(false))
    return entry.done.promise
  }
  const act = (action) => {
    const text = String(action ?? '')
    const next = next_expansion(expanded, text)
    if (next !== null) {
      expanded = next
      notify()
      return Promise.resolve(true)
    }
    const parsed = parse_action(text)
    if (parsed === null) {
      action_failure = `unknown action: ${text}`
      mark_dirty()
      return Promise.resolve(false)
    }
    const plan = plan_action(parsed, view_state())
    if (plan instanceof Error) {
      action_failure = plan.message
      mark_dirty()
      return Promise.resolve(false)
    }
    if (CLOSES.includes(parsed.kind)) expanded = ''
    return start_plan(plan)
  }
  const provider = create_provider({
    id: 'audio',
    title: 'Audio',
    icon: '󰕾',
    interval,
    due: () => dirty,
    update: load,
    element: () => {
      read_levels().then(adopt_levels, the_error)
      return audio_element(view_state(), shown(), levels, offline)
    },
    menu: () => audio_menu(view_state(), { failure: shown(), expanded, pending: pending_entries() }),
    act,
  })
  return Object.freeze({
    ...provider,
    on_change: signal.on_change,
    async act(action, fields = null) {
      return await act(String(action), fields) === true
    },
  })
}

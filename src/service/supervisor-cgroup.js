import { the_error, the_null } from '../async.js'
export const create_cgroup_runtime = ({ cgroup_factory, cgroup_options, sweep }) => {
  const prepare = async (entry) => {
    if (cgroup_factory === null || entry.manager !== 'session') return null
    const adapter = await Promise.resolve()
      .then(() => cgroup_factory(entry.definition, { ...cgroup_options, name: entry.name }))
      .catch(the_error)
    if (adapter === null || adapter === undefined || adapter instanceof Error) return null
    if (typeof adapter.ensure === 'function') await Promise.resolve().then(() => adapter.ensure()).catch(the_error)
    if (typeof adapter.apply_limits === 'function') {
      await Promise.resolve().then(() => adapter.apply_limits(entry.definition.cgroup)).catch(the_error)
    }
    entry.cgroup = adapter
    return adapter
  }
  const sweep_adapter = (adapter) => {
    if (adapter === null || adapter === undefined) return Promise.resolve(null)
    const work = []
    if (typeof adapter.sweep === 'function') {
      work.push(Promise.resolve().then(() => adapter.sweep('SIGKILL')).catch(the_error))
    }
    if (typeof adapter.remove === 'function') work.push(Promise.resolve().then(() => adapter.remove()).catch(the_error))
    return Promise.all(work).then(the_null)
  }
  const release = async (entry) => {
    const cgroup = entry.cgroup, pending = entry.cgroup_loading
    entry.cgroup = null
    entry.cgroup_loading = null
    if (sweep !== true) return
    if (cgroup !== null && cgroup !== undefined) {
      await sweep_adapter(cgroup)
      return
    }
    if (pending !== null && pending !== undefined) {
      Promise.resolve(pending).then(sweep_adapter).catch(the_error)
    }
  }
  const begin = (entry) => {
    if (entry.cgroup_loading !== null || cgroup_factory === null || entry.manager !== 'session') return
    entry.cgroup_loading = prepare(entry).then((adapter) => {
      entry.cgroup_loading = null
      return adapter
    }, (error) => {
      entry.cgroup_loading = null
      return error
    })
  }
  const track_pid = (entry, child) => {
    const pending = entry.cgroup_loading
    if (pending !== null && child.pid !== undefined) {
      Promise.resolve(pending).then((adapter) => {
        if (adapter === null || adapter === undefined || typeof adapter.add_pid !== 'function') return null
        return adapter.add_pid(child.pid)
      }).catch(the_error)
      return
    }
    if (entry.cgroup !== null && typeof entry.cgroup.add_pid === 'function' && child.pid !== undefined) {
      Promise.resolve().then(() => entry.cgroup.add_pid(child.pid)).catch(the_error)
    }
  }
  return { begin, release, track_pid }
}

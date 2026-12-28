export const active_patch_of = (now) => ({
  active: 'active',
  sub: 'running',
  ready: true,
  readyAt: now,
  lastError: null,
  exitCode: null,
  exitSignal: null,
  crashLoop: false,
})
export const failed_patch_of = (reason, status, healthy) => ({
  active: 'failed',
  sub: 'failed',
  ready: false,
  lastError: reason,
  pid: null,
  mainPid: null,
  exitCode: status?.code ?? null,
  exitSignal: status?.signal ?? null,
  crashLoop: false,
  healthy,
})
export const exit_patch_of = (status) => ({
  pid: null,
  mainPid: null,
  ready: false,
  exitCode: status?.code ?? null,
  exitSignal: status?.signal ?? null,
  crashLoop: false,
})
export const dependency_failed_patch_of = (healthy) => ({
  active: 'failed',
  sub: 'failed',
  lastError: 'dependency-failed',
  ready: false,
  crashLoop: false,
  healthy,
})
export const external_patch_of = (now) => ({
  manager: 'host',
  active: 'active',
  sub: 'running',
  ready: true,
  readyAt: now,
  lastError: null,
  crashLoop: false,
  healthy: null,
})
export const waiting_patch_of = () => ({
  active: 'inactive',
  sub: 'waiting',
  ready: false,
  pid: null,
  mainPid: null,
  crashLoop: false,
  healthy: null,
})
export const start_patch_of = (now) => ({
  active: 'activating',
  sub: 'start',
  ready: false,
  pid: null,
  mainPid: null,
  since: now,
  readyAt: null,
  lastError: null,
  exitCode: null,
  exitSignal: null,
  status: null,
  crashLoop: false,
  healthy: null,
})
export const inactive_patch_of = () => ({
  active: 'inactive',
  sub: 'dead',
  ready: false,
  pid: null,
  mainPid: null,
  crashLoop: false,
  healthy: null,
})
export const deactivating_patch_of = () => ({
  active: 'deactivating',
  sub: 'stop',
  ready: false,
  healthy: null,
})
export const stopped_patch_of = (status) => ({
  active: 'inactive',
  sub: 'dead',
  ready: false,
  pid: null,
  mainPid: null,
  exitCode: status?.code ?? null,
  exitSignal: status?.signal ?? null,
  lastError: null,
  crashLoop: false,
  healthy: null,
})

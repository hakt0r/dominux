// plan — classification and the human-readable report.

import { assert, test } from 'test:runner'
import { build_plan, format_report, LOST, MIGRATABLE, RECREATE } from '../../src/server/migrate/plan.js'

const resource = (id, type, payload = {}) => ({ id, type, owner: 1, payload })

const snapshot_of = (resources, extras = {}) => ({
  format: 'dominux-seat',
  version: 1,
  resources,
  clients: [],
  input: { grabs: { pendingCount: 0 } },
  ...extras,
})

const status_of = (plan, id) => plan.entries.find((entry) => entry.id === id).status

await test('fences and shm segments are lost, plain records migrate', () => {
  const plan = build_plan(snapshot_of([
    resource(0x10, 'window', { width: 1 }),
    resource(0x11, 'fence', { drawable: 0x10, triggered: true }),
    resource(0x12, 'segment', { kind: 'shm' }),
    resource(0x13, 'gc', { values: {} }),
  ]))
  assert.equal(status_of(plan, 0x10), MIGRATABLE, 'a window is plain state')
  assert.equal(status_of(plan, 0x11), LOST, 'a fence owns an fd')
  assert.equal(status_of(plan, 0x12), LOST, 'an shm segment owns a mapping')
  assert.equal(plan.counts[LOST], 2, 'both fd-backed records are lost')
})

await test('a pixmap without captured pixels is rebuilt empty', () => {
  const plan = build_plan(snapshot_of([
    resource(0x20, 'pixmap', { width: 2, height: 2, pixels: null }),
    resource(0x21, 'pixmap', { width: 2, height: 2, pixels: new Uint8Array([1, 2, 3, 4]) }),
  ]))
  assert.equal(status_of(plan, 0x20), RECREATE, 'no pixels means no content')
  assert.equal(status_of(plan, 0x21), MIGRATABLE, 'captured pixels move')
})

await test('a system counter is rebuilt while a client counter moves', () => {
  const plan = build_plan(snapshot_of([
    resource(0x1ff01, 'counter', { system: true, value: 3 }),
    resource(0x30, 'counter', { system: false, value: 7 }),
  ]))
  assert.equal(status_of(plan, 0x1ff01), RECREATE, 'the destination owns its vblank clock')
  assert.equal(status_of(plan, 0x30), MIGRATABLE, 'a client counter keeps its value')
})

await test('an unknown record type is reported for recreation, not dropped', () => {
  const plan = build_plan(snapshot_of([resource(0x40, 'mystery', {})]))
  assert.equal(status_of(plan, 0x40), RECREATE)
  assert.match(format_report(plan), /mystery 0x40/, 'the report names the record')
})

await test('queued fds, local selection clients and frozen events are warnings', () => {
  const plan = build_plan({
    format: 'dominux-seat',
    version: 1,
    resources: [],
    clients: [
      { id: 1, outFds: 2, inFds: 1, local: false },
      { id: 2, outFds: 0, inFds: 0, local: true },
    ],
    input: { grabs: { pendingCount: 4 } },
  })
  assert.equal(plan.warnings.length, 4, 'one warning per lost queue plus the local bridge')
  assert.match(format_report(plan), /client 1: 2 queued fd/)
  assert.match(format_report(plan), /server-local selection/)
  assert.match(format_report(plan), /4 frozen pointer event/)
})

await test('a Wayland seat is reported as requiring a warm reconnect', () => {
  const plan = build_plan({ format: 'dominux-seat', version: 1, resources: [], clients: [], input: {}, wayland: true })
  assert.match(format_report(plan), /Wayland surfaces are connection-scoped/)
})

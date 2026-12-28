// bar-outputs — RANDR parsing, per-output panel geometry and the supervisor's
// hotplug reconciliation. Replies are hand-built packets, no X server involved.

import { assert, test } from 'test:runner'
import { u32_at } from 'rt:x11/wire.js'
import {
  collect_outputs,
  crtc_info_request,
  fallback_output,
  monitors_request,
  order_outputs,
  output_info_request,
  panel_geometry,
  parse_monitors,
  primary_output_id,
  query_version_request,
  screen_resources_request,
  strut_edges,
  strut_values,
  unique_outputs,
} from '../src/bar/outputs.js'
import { panel_args, reconcile, same_output } from '../src/bar/supervise.js'

const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const put8 = (bytes, at, value) => view(bytes).setUint8(at, value)
const put16 = (bytes, at, value) => view(bytes).setUint16(at, value & 0xffff, true)
const put32 = (bytes, at, value) => view(bytes).setUint32(at, value >>> 0, true)
const put_text = (bytes, at, text) => bytes.set(new TextEncoder().encode(text), at)

const reply = (size, extra_words = 0) => {
  const bytes = new Uint8Array(size)
  put8(bytes, 0, 1)
  put16(bytes, 4, extra_words)
  return bytes
}

const extension_reply = (present, opcode) => {
  const bytes = reply(32)
  put8(bytes, 8, present ? 1 : 0)
  put8(bytes, 9, opcode)
  return bytes
}

const version_reply = (major, minor) => {
  const bytes = reply(32)
  put32(bytes, 8, major)
  put32(bytes, 12, minor)
  return bytes
}

const resources_reply = (outputs) => {
  const crtcs = [...new Set(outputs.map((output) => output.crtc))]
  const size = 32 + (crtcs.length + outputs.length) * 4
  const bytes = reply(size, (crtcs.length + outputs.length) * 4 / 4)
  put16(bytes, 16, crtcs.length)
  put16(bytes, 18, outputs.length)
  crtcs.forEach((crtc, at) => put32(bytes, 32 + at * 4, crtc))
  outputs.forEach((output, at) => put32(bytes, 32 + (crtcs.length + at) * 4, output.id))
  return bytes
}

const output_info_reply = (output) => {
  const name = new TextEncoder().encode(output.name)
  const size = 36 + 4 + Math.ceil(name.length / 4) * 4
  const bytes = reply(size, (size - 32) / 4)
  put32(bytes, 12, output.crtc)
  put8(bytes, 24, output.connection ?? 0)
  put16(bytes, 26, 1)
  put16(bytes, 34, name.length)
  put32(bytes, 36, output.crtc)
  put_text(bytes, 40, output.name)
  return bytes
}

const crtc_info_reply = (crtc) => {
  const bytes = reply(32)
  view(bytes).setInt16(12, crtc.x, true)
  view(bytes).setInt16(14, crtc.y, true)
  put16(bytes, 16, crtc.width)
  put16(bytes, 18, crtc.height)
  return bytes
}

const primary_reply = (output) => {
  const bytes = reply(32)
  put32(bytes, 8, output)
  return bytes
}

const monitors_reply = (monitors) => {
  const outputs = monitors.reduce((sum, monitor) => sum + monitor.outputs.length, 0)
  const size = 32 + monitors.length * 24 + outputs * 4
  const bytes = reply(size, (monitors.length * 24 + outputs * 4) / 4)
  put32(bytes, 12, monitors.length)
  put32(bytes, 16, outputs)
  let at = 32
  for (const monitor of monitors) {
    put32(bytes, at, monitor.name_atom ?? 1)
    put8(bytes, at + 4, monitor.primary ? 1 : 0)
    put8(bytes, at + 5, 1)
    put16(bytes, at + 6, monitor.outputs.length)
    view(bytes).setInt16(at + 8, monitor.x, true)
    view(bytes).setInt16(at + 10, monitor.y, true)
    put16(bytes, at + 12, monitor.width)
    put16(bytes, at + 14, monitor.height)
    monitor.outputs.forEach((output, index) => put32(bytes, at + 24 + index * 4, output))
    at += 24 + monitor.outputs.length * 4
  }
  return bytes
}

const fake_randr = (spec = {}) => {
  const crtcs = new Map((spec.outputs ?? []).map((output) => [output.crtc, output]))
  const infos = new Map((spec.outputs ?? []).map((output) => [output.id, output]))
  return async (packet) => {
    if (packet[0] === 98) return extension_reply(spec.present !== false, spec.opcode ?? 140)
    switch (packet[1]) {
      case 0:
        return version_reply(1, spec.version ?? 6)
      case 25:
        return resources_reply(spec.outputs ?? [])
      case 9:
        return output_info_reply(infos.get(u32_at(packet, 4)))
      case 20:
        return crtc_info_reply(crtcs.get(u32_at(packet, 4)))
      case 31:
        return primary_reply(spec.primary ?? 0)
      case 42:
        return monitors_reply(spec.monitors ?? [])
      default:
        throw new Error(`unexpected RANDR minor ${packet[1]}`)
    }
  }
}

const screen = { width: 3840, height: 1080 }
const laptop = { id: 0x22, name: 'eDP-1', crtc: 0x12, x: 0, y: 0, width: 1680, height: 1050 }
const monitor = { id: 0x21, name: 'HDMI-1', crtc: 0x11, x: 1680, y: 0, width: 1920, height: 1080 }

await test('RANDR request packets carry the documented minor opcodes and lengths', () => {
  assert.deepEqual(Array.from(screen_resources_request(140, 0x1234)), [140, 25, 2, 0, 0x34, 0x12, 0, 0])
  assert.deepEqual(Array.from(output_info_request(140, 0x2a)), [140, 9, 3, 0, 42, 0, 0, 0, 0, 0, 0, 0])
  assert.deepEqual(Array.from(crtc_info_request(140, 0x2a)), [140, 20, 3, 0, 42, 0, 0, 0, 0, 0, 0, 0])
  assert.deepEqual(Array.from(monitors_request(140, 5)), [140, 42, 3, 0, 5, 0, 0, 0, 1, 0, 0, 0])
  assert.deepEqual(Array.from(query_version_request(140)), [140, 0, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0])
})

await test('monitors parse primary first and keep their output list', () => {
  const bytes = monitors_reply([
    { name_atom: 11, primary: false, x: 1680, y: 0, width: 1920, height: 1080, outputs: [0x21] },
    { name_atom: 12, primary: true, x: 0, y: 0, width: 1680, height: 1050, outputs: [0x22] },
  ])
  const monitors = parse_monitors(bytes)
  assert.deepEqual(monitors, [
    { name_atom: 11, primary: false, x: 1680, y: 0, width: 1920, height: 1080, outputs: [0x21] },
    { name_atom: 12, primary: true, x: 0, y: 0, width: 1680, height: 1050, outputs: [0x22] },
  ])
  assert.equal(primary_output_id(null, monitors, [0x21, 0x22]), 0x22)
  const ordered = order_outputs([
    { ...laptop, primary: false },
    { ...monitor, primary: true },
  ])
  assert.deepEqual(ordered.map((output) => output.name), ['HDMI-1', 'eDP-1'])
})

await test('collect_outputs resolves crtc geometry, names and the primary output', async () => {
  const outputs = await collect_outputs({
    root: 0x50,
    screen,
    roundtrip: fake_randr({ outputs: [monitor, laptop], primary: laptop.id }),
  })
  assert.deepEqual(outputs, [
    { id: 0x22, name: 'eDP-1', x: 0, y: 0, width: 1680, height: 1050, primary: true },
    { id: 0x21, name: 'HDMI-1', x: 1680, y: 0, width: 1920, height: 1080, primary: false },
  ])
})

await test('a missing primary output falls back to the first output', async () => {
  const outputs = await collect_outputs({
    root: 0x50,
    screen,
    roundtrip: fake_randr({ outputs: [monitor, laptop], primary: 0 }),
  })
  assert.deepEqual(outputs.map((output) => output.name), ['HDMI-1', 'eDP-1'], 'RANDR order decides')
  assert.equal(outputs[0].primary, true)
  assert.equal(outputs[1].primary, false)
})

await test('mirrored outputs collapse to one panel and keep the primary record', () => {
  const mirrored = { ...monitor, id: 0x23, name: 'HDMI-2', crtc: 0x13, primary: false }
  const outputs = unique_outputs([{ ...monitor, primary: false }, { ...laptop, primary: true }, mirrored])
  assert.equal(outputs.length, 2)
  assert.equal(outputs.find((output) => output.name === 'eDP-1').primary, true)
})

await test('panel geometry takes the output x, top or bottom y and its width', () => {
  assert.deepEqual(panel_geometry(laptop, { height: 24, position: 'top' }), { x: 0, y: 0, width: 1680, height: 24 })
  assert.deepEqual(panel_geometry(monitor, { height: 32, position: 'bottom' }), {
    x: 1680,
    y: 1048,
    width: 1920,
    height: 32,
  })
  assert.deepEqual(panel_geometry(laptop, { height: 24, position: 'bottom' }), {
    x: 0,
    y: 1026,
    width: 1680,
    height: 24,
  })
  assert.deepEqual(panel_geometry(monitor, { height: 24, position: 'top', width: 1680 }), {
    x: 1680,
    y: 0,
    width: 1680,
    height: 24,
  })
  assert.deepEqual(panel_geometry({ ...monitor, x: 0, y: 1080 }, { height: 24, position: 'bottom' }), {
    x: 0,
    y: 2136,
    width: 1920,
    height: 24,
  })
})

await test('strut values span only this output and use its edge', () => {
  const top = panel_geometry(monitor, { height: 24, position: 'top' })
  const bottom = panel_geometry(monitor, { height: 24, position: 'bottom' })
  assert.deepEqual(strut_values(top, 'top'), [0, 0, 24, 0, 0, 0, 0, 0, 1680, 3599, 0, 0])
  assert.deepEqual(strut_values(bottom, 'bottom'), [0, 0, 0, 24, 0, 0, 0, 0, 0, 0, 1680, 3599])
  assert.deepEqual(strut_edges(24, 'top'), [0, 0, 24, 0])
  assert.deepEqual(strut_edges(24, 'bottom'), [0, 0, 0, 24])
})

await test('a panel is spawned with the supervisor pid as its lease', () => {
  const command = ['dominux', 'bar', '--position', 'top']
  assert.deepEqual(panel_args(command, { ...laptop, primary: true }, 4242), [
    'dominux',
    'bar',
    '--position',
    'top',
    '--output',
    'eDP-1',
    '--no-supervise',
    '--parent-pid',
    '4242',
  ])
})

await test('only the primary panel is spawned with the tray roles', () => {
  const command = ['jsrex', 'run', 'dominux.js', 'bar', '--display', ':0']
  assert.deepEqual(panel_args(command, { ...laptop, primary: true }), [
    'jsrex',
    'run',
    'dominux.js',
    'bar',
    '--display',
    ':0',
    '--output',
    'eDP-1',
    '--no-supervise',
  ])
  assert.deepEqual(panel_args(command, { ...monitor, primary: false }), [
    'jsrex',
    'run',
    'dominux.js',
    'bar',
    '--display',
    ':0',
    '--output',
    'HDMI-1',
    '--no-supervise',
    '--no-dock',
    '--secondary',
    '--applets',
  ])
})

const fake_child = (args, spawns, killed) => {
  let settle = () => {}
  const status = new Promise((resolve) => {
    settle = resolve
  })
  const child = {
    pid: spawns.length + 100,
    args,
    status,
    kill(signal) {
      killed.push({ pid: child.pid, signal })
      settle({ code: 0, signal, success: true })
    },
  }
  spawns.push(child)
  return child
}

const harness = () => {
  const spawns = []
  const killed = []
  const spawn = (args) => fake_child(args, spawns, killed)
  return { spawns, killed, spawn }
}

await test('hotplug adds one panel and leaves the existing one alone', async () => {
  const { spawns, killed, spawn } = harness()
  const panels = new Map()
  const command = ['bar']
  const first = { ...laptop, primary: true }
  const second = { ...monitor, primary: false }
  let changes = await reconcile({ panels, outputs: [first], command, spawn })
  assert.deepEqual(changes, { added: ['eDP-1'], removed: [], kept: [] })
  assert.equal(spawns.length, 1)
  changes = await reconcile({ panels, outputs: [first, second], command, spawn })
  assert.deepEqual(changes, { added: ['HDMI-1'], removed: [], kept: ['eDP-1'] })
  assert.equal(spawns.length, 2)
  assert.deepEqual(killed, [], 'plugging in a screen kills nothing')
  changes = await reconcile({ panels, outputs: [first], command, spawn })
  assert.deepEqual(changes, { added: [], removed: ['HDMI-1'], kept: ['eDP-1'] })
  assert.deepEqual(killed.map((entry) => entry.pid), [spawns[1].pid], 'only the removed panel stops')
})

await test('a moved output restarts its own panel, not the others', async () => {
  const { spawns, killed, spawn } = harness()
  const panels = new Map()
  const command = ['bar']
  const first = { ...laptop, primary: true }
  const second = { ...monitor, primary: false }
  await reconcile({ panels, outputs: [first, second], command, spawn })
  const moved = { ...second, x: 0, y: 1080 }
  const changes = await reconcile({ panels, outputs: [first, moved], command, spawn })
  assert.deepEqual(changes, { added: ['HDMI-1'], removed: ['HDMI-1'], kept: ['eDP-1'] })
  assert.deepEqual(killed.map((entry) => entry.pid), [spawns[1].pid])
  assert.equal(spawns.length, 3)
  assert.equal(same_output(first, panels.get('eDP-1').output), true)
  assert.equal(same_output(moved, panels.get('HDMI-1').output), true)
})

await test('the primary role moving restarts both affected panels in place', async () => {
  const { spawns, spawn } = harness()
  const panels = new Map()
  const command = ['bar']
  const first = { ...laptop, primary: true }
  const second = { ...monitor, primary: false }
  await reconcile({ panels, outputs: [first, second], command, spawn })
  const changes = await reconcile({
    panels,
    outputs: [{ ...first, primary: false }, { ...second, primary: true }],
    command,
    spawn,
  })
  assert.deepEqual(changes.added, ['eDP-1', 'HDMI-1'])
  assert.deepEqual(changes.removed, ['eDP-1', 'HDMI-1'])
  assert.equal(spawns.length, 4)
})

await test('a session without RANDR falls back to the root and one panel', async () => {
  const outputs = await collect_outputs({ root: 0x50, screen, roundtrip: fake_randr({ present: false }) })
  assert.deepEqual(outputs, [fallback_output(screen)])
  assert.deepEqual(outputs[0], { id: 0, name: 'root', x: 0, y: 0, width: 3840, height: 1080, primary: true })
})

await test('a single connected output is the primary panel', async () => {
  const outputs = await collect_outputs({
    root: 0x50,
    screen,
    roundtrip: fake_randr({ outputs: [laptop], primary: 0 }),
  })
  assert.deepEqual(outputs, [{ id: 0x22, name: 'eDP-1', x: 0, y: 0, width: 1680, height: 1050, primary: true }])
  assert.deepEqual(panel_geometry(outputs[0], { height: 24, position: 'top', width: 0 }), {
    x: 0,
    y: 0,
    width: 1680,
    height: 24,
  })
})

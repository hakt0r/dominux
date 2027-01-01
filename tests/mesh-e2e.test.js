// mesh-e2e — two in-process mesh services on two fake local X displays,
// exercising the real service loop: share/open over mesh/control, damage
// frames and acks, proxy input → source injection, text clipboard in both
// directions and retargeting a view with move.
import { assert, test } from 'test:runner'
import { mkdir, remove } from 'rt:io'
import { create_manager } from '../src/mesh/manager.js'
import { start_mesh } from '../src/subsystems/mesh/index.js'
import { control_path, control_request } from '../src/mesh/control.js'
import { create_source } from '../src/mesh/source.js'
import { encode_token } from '../src/mesh/config.js'
import {
  CHANGE_ATTRIBUTES,
  CHANGE_PROPERTY,
  concat,
  CONFIGURE_WINDOW,
  CONVERT_SELECTION,
  CREATE_WINDOW,
  DAMAGE_FIRST_EVENT,
  DAMAGE_MAJOR,
  decoder,
  DELETE_PROPERTY,
  DESTROY_WINDOW,
  encoder,
  error_reply,
  fake_shim,
  GET_GEOMETRY,
  GET_IMAGE,
  GET_INPUT_FOCUS,
  GET_KEYBOARD_MAPPING,
  GET_PROPERTY,
  GET_SELECTION_OWNER,
  GET_WINDOW_ATTRIBUTES,
  GRAB_POINTER,
  i16_at,
  i32_at,
  INTERN_ATOM,
  MAP_WINDOW,
  peer_config,
  PUT_IMAGE,
  QUERY_EXTENSION,
  QUERY_TREE,
  reply,
  ROOT,
  SEND_EVENT,
  SET_SELECTION_OWNER,
  sleep,
  SOURCE_XID,
  temp_root,
  TOKEN,
  u16_at,
  u32_at,
  u32_bytes,
  UNGRAB_POINTER,
  wait_for,
  WINDOW,
  WINDOW_META,
  XI_MAJOR,
  XTEST_MAJOR,
} from './mesh-e2e-helpers.js'
import { create_fake_display } from './mesh-e2e-display.js'
await test('two displays: share, open, frames, acks, input, clipboard and move end to end', async () => {
  const roots = []
  const services = []
  const managers = []
  try {
    const displayA = create_fake_display({ host: 'desktop-a', display: ':1' })
    const displayB = create_fake_display({ host: 'laptop', display: ':2' })
    displayA.setup_source_window()
    const connA = {
      source: displayA.connection('source'),
      proxy: displayA.connection('proxy'),
      inject: displayA.connection('inject'),
      clipboard: displayA.connection('clipboard'),
    }
    const connB = {
      source: displayB.connection('source'),
      proxy: displayB.connection('proxy'),
      inject: displayB.connection('inject'),
      clipboard: displayB.connection('clipboard'),
    }

    const rootA = await temp_root('a')
    roots.push(rootA)
    const handleA = await start_mesh({ runtime: rootA }, {
      config: {
        id: 'desktop-a',
        displays: [':1'],
        listen: '127.0.0.1:7444',
        peers: { laptop: peer_config('127.0.0.1:1') },
      },
      manager_options: { port: 0, connect_timeout_ms: 2000 },
      x_connections: connA,
      x_clipboard_options: {},
      loop_interval_ms: 10,
      runtime: rootA,
    })
    assert.ok(!(handleA instanceof Error), handleA?.message)
    services.push(handleA)
    const portA = handleA.manager.listener.port
    assert.ok(portA > 0)

    const managerC = create_manager({
      config: {
        id: 'tablet',
        displays: [':2'],
        listen: '127.0.0.1:7444',
        peers: { laptop: peer_config('127.0.0.1:1') },
      },
      source: create_source({
        windows: [WINDOW_META],
        subscribe: async () => ({ ok: true, meta: WINDOW_META }),
      }),
      port: 0,
      connect_timeout_ms: 2000,
    })
    managers.push(managerC)
    const startedC = await managerC.start()
    assert.ok(startedC.ok, JSON.stringify(startedC.errors ?? startedC.message))
    const portC = startedC.port
    assert.ok((await managerC.share({ window: WINDOW, peers: ['laptop'] })).ok)

    const rootB = await temp_root('b')
    roots.push(rootB)
    const handleB = await start_mesh({ runtime: rootB }, {
      config: {
        id: 'laptop',
        displays: [':2'],
        listen: '127.0.0.1:7444',
        peers: {
          'desktop-a': peer_config(`127.0.0.1:${portA}`),
          tablet: peer_config(`127.0.0.1:${portC}`),
        },
      },
      manager_options: { port: 0, connect_timeout_ms: 2000 },
      x_connections: connB,
      x_clipboard_options: {},
      loop_interval_ms: 10,
      runtime: rootB,
    })
    assert.ok(!(handleB instanceof Error), handleB?.message)
    services.push(handleB)

    const controlA = control_path(rootA)
    const controlB = control_path(rootB)

    const statusA = await control_request({ path: controlA, request: { id: 1, op: 'status' } })
    assert.equal(statusA.ok, true)
    assert.equal(statusA.node, 'desktop-a')
    assert.equal(statusA.mdns.enabled, false)
    const listA = await control_request({ path: controlA, request: { id: 2, op: 'list' } })
    assert.equal(listA.ok, true)
    assert.ok(listA.windows.some((entry) => entry.window === WINDOW && entry.title === 'Terminal'))

    const shared = await control_request({
      path: controlA,
      request: { id: 3, op: 'share', window: '0x400001', peers: ['laptop'] },
    })
    assert.equal(shared.ok, true, shared.error)
    assert.equal(shared.window, WINDOW)

    const opened = await control_request({
      path: controlB,
      request: { id: 4, op: 'open', peer: 'desktop-a', window: WINDOW },
    })
    assert.equal(opened.ok, true, opened.error)
    assert.equal(opened.peer, 'desktop-a')
    assert.ok(await wait_for(() => handleB.manager.proxy.get(WINDOW)?.frames >= 1), 'initial frame presented')
    assert.ok(await wait_for(() => handleA.manager.session_for('laptop') !== null))
    const sessionA = handleA.manager.session_for('laptop')
    assert.ok(
      await wait_for(() =>
        sessionA.peer.subscriptions.get(WINDOW)?.lastAckSerial >= 1 &&
        sessionA.peer.subscriptions.get(WINDOW)?.outstanding === null
      ),
      'initial frame acked',
    )
    const proxyXid = handleB.manager.proxy.backend.local_xid(WINDOW)
    assert.ok(proxyXid > 0)
    const images = displayB.state.put_images.filter((entry) => entry.window === proxyXid)
    assert.ok(images.length >= 1, 'the proxy presented pixels with PutImage')
    assert.equal(images[0].width, 16)
    assert.equal(images[0].height, 12)
    assert.deepEqual([...images[0].bytes.subarray(0, 8)], [0, 0, 7, 0xff, 1, 0, 7, 0xff])

    const damageId = [...displayA.state.damages.keys()][0]
    assert.ok(damageId !== undefined, 'source subscribed with DAMAGE')
    displayA.push_event(connA.source, {
      kind: 'damage',
      type: DAMAGE_FIRST_EVENT,
      damage: damageId,
      drawable: SOURCE_XID,
      window: SOURCE_XID,
      rect: { x: 1, y: 1, w: 2, h: 2 },
      area: { x: 1, y: 1, width: 2, height: 2 },
    })
    assert.ok(await wait_for(() => handleB.manager.proxy.get(WINDOW)?.frames >= 2), 'damage frame presented')
    assert.equal(handleB.manager.proxy.get(WINDOW).last_frame.full, false)
    assert.deepEqual(handleB.manager.proxy.get(WINDOW).last_frame.rects, [{ x: 1, y: 1, w: 2, h: 2 }])
    assert.ok(
      await wait_for(() =>
        sessionA.peer.subscriptions.get(WINDOW)?.lastAckSerial >= 2 &&
        sessionA.peer.subscriptions.get(WINDOW)?.outstanding === null
      ),
      'damage frame acked',
    )
    assert.ok(displayA.state.subtractions.includes(damageId), 'damage was subtracted after capture')

    displayB.push_event(connB.proxy, {
      type: 6,
      detail: 0,
      time: 0,
      root: ROOT,
      window: proxyXid,
      child: 0,
      x: 5,
      y: 6,
      state: 0,
    })
    displayB.push_event(connB.proxy, {
      type: 4,
      detail: 1,
      time: 0,
      root: ROOT,
      window: proxyXid,
      child: 0,
      x: 7,
      y: 8,
      state: 0,
    })
    displayB.push_event(connB.proxy, {
      type: 5,
      detail: 1,
      time: 0,
      root: ROOT,
      window: proxyXid,
      child: 0,
      x: 7,
      y: 8,
      state: 0,
    })
    displayB.push_event(connB.proxy, {
      type: 2,
      keycode: 8,
      time: 0,
      root: ROOT,
      window: proxyXid,
      child: 0,
      x: 7,
      y: 8,
      state: 0,
    })
    displayB.push_event(connB.proxy, {
      type: 3,
      keycode: 8,
      time: 0,
      root: ROOT,
      window: proxyXid,
      child: 0,
      x: 7,
      y: 8,
      state: 0,
    })
    displayB.push_event(connB.proxy, { type: 9, detail: 0, window: proxyXid, event: proxyXid, mode: 0, time: 0 })
    assert.ok(
      await wait_for(() =>
        displayA.state.fake_inputs.some((entry) => entry.type === 4 && entry.detail === 1 && entry.deviceid === 10)
      ),
      'button press reached the source virtual pointer',
    )
    assert.ok(
      await wait_for(() =>
        displayA.state.fake_inputs.some((entry) => entry.type === 5 && entry.detail === 1 && entry.deviceid === 10)
      ),
      'button release reached the source',
    )
    assert.ok(
      await wait_for(() =>
        displayA.state.fake_inputs.some((entry) => entry.type === 2 && entry.detail === 8 && entry.deviceid === 11)
      ),
      'key press reached the source virtual keyboard',
    )
    assert.ok(
      displayA.state.warps.some((entry) =>
        entry.deviceid === 10 && entry.window === SOURCE_XID &&
        Math.round(entry.x) === 7 && Math.round(entry.y) === 8
      ),
      'motion/button warped the virtual pointer',
    )
    assert.ok(
      await wait_for(() =>
        displayA.state.focus.some((entry) => entry.window === SOURCE_XID && entry.deviceid === 11)
      ),
      'focus used the virtual keyboard',
    )
    assert.equal(handleA.manager.input.injected().length >= 5, true)

    const localCopy = await handleA.manager.clipboard.on_local_data({
      selection: 'CLIPBOARD',
      mime: 'UTF8_STRING',
      text: 'hello from A',
    })
    assert.equal(localCopy.ok, true, JSON.stringify(localCopy.errors))
    assert.ok(
      await wait_for(() => handleB.manager.clipboard.text('CLIPBOARD') === 'hello from A'),
      'B received A clipboard',
    )
    assert.equal(handleB.manager.clipboard.x_clipboard.local('CLIPBOARD').text, 'hello from A')
    const clipboardAtomB = displayB.atom_id('CLIPBOARD')
    assert.equal(displayB.state.selection_owners.get(clipboardAtomB), handleB.clipboard_adapter.window_id)

    const remoteCopy = await handleB.manager.clipboard.on_local_data({
      selection: 'CLIPBOARD',
      mime: 'UTF8_STRING',
      text: 'copy from B',
    })
    assert.equal(remoteCopy.ok, true, JSON.stringify(remoteCopy.errors))
    assert.ok(
      await wait_for(() => handleA.manager.clipboard.text('CLIPBOARD') === 'copy from B'),
      'A received B clipboard',
    )
    assert.equal(handleA.manager.clipboard.x_clipboard.local('CLIPBOARD').text, 'copy from B')

    const moved = await control_request({
      path: controlB,
      request: { id: 5, op: 'move', window: WINDOW, to: 'tablet' },
    })
    assert.equal(moved.ok, true, moved.error)
    assert.equal(moved.from, 'desktop-a')
    assert.equal(moved.to, 'tablet')
    assert.ok(await wait_for(() => handleB.manager.proxy.get(WINDOW)?.peer === 'tablet'), 'proxy reopened from tablet')
    assert.ok(await wait_for(() => !sessionA.peer.subscriptions.has(WINDOW)), 'source unsubscribed the old view')
    const listB = await control_request({ path: controlB, request: { id: 6, op: 'list' } })
    assert.equal(listB.ok, true)
    assert.deepEqual(listB.views, [{ window: WINDOW, peer: 'tablet' }])
    assert.equal(
      displayB.state.destroyed.some((entry) => entry.window === proxyXid),
      true,
      'old proxy window destroyed',
    )
    assert.ok(
      displayB.state.created.filter((entry) => entry.role === 'proxy' && entry.window !== proxyXid).length >= 1,
      'new proxy window created',
    )
    assert.ok(await wait_for(() => managerC.session_for('laptop')?.peer.subscriptions.has(WINDOW)))

    await handleB.close()
    await handleA.close()
    await managerC.stop()
    assert.equal(handleA.manager.stopped, true)
    assert.equal(handleB.manager.stopped, true)
    assert.equal(managerC.stopped, true)
    assert.equal(connA.source.closed, true)
    assert.equal(connB.proxy.closed, true)
  } finally {
    for (const handle of services) await handle.close().catch(() => {})
    for (const manager of managers) await manager.stop().catch(() => {})
    for (const root of roots) await remove(root, { recursive: true }).catch(() => {})
  }
})

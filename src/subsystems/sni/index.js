import { env as runtime_env, readFile, stat } from 'rt:io'; import { connect as connect_bus } from '../../dbus/index.js'; import { create_watcher } from '../../tray/sni/index.js'; import { create_ipc_server, send_to_client } from '../../tray/ipc/socket.js'; import { control_path } from '../../tray/ipc/paths.js'; import { create_theme_resolver } from '../../icon/theme.js'; import { icon_hash, icon_sources, item_record } from '../../tray/records.js'; const the_error = (error) => error; const noop = () => {}; const attempt = (fn) => Promise.resolve().then(fn).catch(the_error); const text_of = (value) => String(value ?? '').trim(); const WAIT_MS = 8; const RETRY_MS = 500; const MAX_RETRY_MS = 30_000; const wait_signal = (signal) => (signal?.aborted === true
  ? Promise.resolve()
  : new Promise((resolve) => signal?.addEventListener?.('abort', resolve, { once: true })))
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)); const read_var = (ctx, options, key) => {
  const from_options = options.env?.[key]; if (from_options !== undefined && from_options !== null) return from_options; const from_ctx = ctx.env?.[key]; if (from_ctx !== undefined && from_ctx !== null) return from_ctx; return runtime_env(key) }
const resolve_target = (options) => {
  const explicit = Number(options.icon_target ?? options.target); if (Number.isFinite(explicit) && explicit > 0) return Math.trunc(explicit); return Number(options.iconSize) > 0 ? Math.trunc(Number(options.iconSize)) : 22 }
const icons_of_records = (records) => {
  const table = new Map(); for (const record of records) {
    for (const icon of icon_sources(record)) {
      if (icon === null || icon === undefined || !(icon.width > 0) || !(icon.height > 0) || !icon.rgba) continue; const hash = icon_hash(icon); if (!table.has(hash)) {
        table.set(hash, Object.freeze({
          hash, width: icon.width, height: icon.height,
          rgba: icon.rgba instanceof Uint8Array ? icon.rgba : Uint8Array.from(icon.rgba), })) } } }
  return table }
const snapshot_of = (watcher) => {
  const records = watcher === null ? [] : watcher.items(); const items = records.map(item_record); return {
    items,
    icons: icons_of_records(records),
    key: JSON.stringify(items.map((item) => [
      item.key, item.id, item.title, item.status, item.icon, item.tooltip,
      item.attention, item.overlay, item.itemIsMenu, item.menuAvailable,
      item.orderingIndex, item.category, item.windowId, item.iconThemePath, item.xAyatanaLabel,
    ])), } }
const send_icons = (server, client, table) => {
  if (!(client.context.sent_icons instanceof Set)) client.context.sent_icons = new Set(); for (const [hash, icon] of table) {
    if (client.context.sent_icons.has(hash)) continue; const failure = send_to_client(server.state, client, { v: 1, type: 'icon', hash, width: icon.width, height: icon.height }, icon.rgba); if (failure instanceof Error) return; client.context.sent_icons.add(hash) } }
const CTX_OPTIONS = Object.freeze([
  'bus', 'watcher', 'watcher_factory', 'connect_bus', 'icon_resolver', 'resolver',
  'icon_target', 'target', 'milli', 'icon_theme', 'theme', 'icon_color', 'color',
]); const options_of = (ctx, raw_options) => {
  const from_ctx = Object.fromEntries(CTX_OPTIONS.filter((key) => ctx[key] !== undefined).map((key) => [key, ctx[key]])); const deps = ctx.deps !== null && typeof ctx.deps === 'object' ? ctx.deps : {}; return { ...from_ctx, ...deps, ...(raw_options ?? {}) } }
const retry_delay = (failures) => Math.min(MAX_RETRY_MS, RETRY_MS * 2 ** Math.min(failures, 8)); export const start_sni = async (ctx = {}, raw_options = {}) => {
  const options = options_of(ctx, raw_options); const runtime = text_of(options.runtime ?? ctx.runtime) || text_of(read_var(ctx, options, 'DOMINUX_RUNTIME_DIR')); const socket_path = text_of(options.control_path) || control_path('sni', runtime); const inherited = typeof options.listen === 'function'
    ? options.listen('control')
    : typeof ctx.listen === 'function' ? ctx.listen('control') : null
  const fd = Number.isInteger(options.control_fd) ? options.control_fd : Number.isInteger(inherited) ? inherited : null; const log = typeof ctx.log === 'function' ? (message) => ctx.log(`sni: ${message}`) : (message) => console.error(`sni: ${message}`); const target = resolve_target(options); const icon_resolver = options.icon_resolver ?? options.resolver ?? create_theme_resolver({
    readFile: options.read_file ?? readFile,
    stat: options.stat ?? stat,
    env: (key) => read_var(ctx, options, key),
    target,
    scale: Number(options.milli ?? 1000) / 1000,
    theme: text_of(options.icon_theme ?? options.theme) || 'hicolor',
    color: options.icon_color ?? options.color ?? '#ffffff', })
  let watcher = options.watcher ?? null; let bus = options.bus ?? null; if (watcher !== null && typeof watcher.start === 'function' && watcher.started !== true) await attempt(() => watcher.start()); let generation = 1; let seq = 0; let last_key = null; let icons = new Map(); let closed = false; let next_bus_attempt = 0; let failures = 0; let server = null; const client_state = (client) => {
    if (!(client.context.menus instanceof Map)) {
      client.context.menus = new Map(); client.context.revisions = new Map(); client.context.orders = new Map(); client.context.output = null }
    return client.context }
  const broadcast_state = (force = false) => {
    const snapshot = snapshot_of(watcher); const changed = force || snapshot.key !== last_key; if (changed) {
      last_key = snapshot.key; seq += 1; icons = snapshot.icons }
    for (const client of server.client_list()) {
      const needed = client.context.needs_state === true; if (changed || needed) {
        client.context.needs_state = false; send_icons(server, client, icons); send_to_client(server.state, client, { v: 1, type: 'state', seq, generation, items: snapshot.items }) } }
    return snapshot }
  const send_menu = (client, key, model) => {
    const state = client_state(client); const order = (state.orders.get(key) ?? 0) + 1; state.orders.set(key, order); state.menus.set(key, model); state.revisions.set(key, order); send_to_client(server.state, client, { v: 1, type: 'menu', key, menuSeq: order, revision: order, model }); return { key, menuSeq: order, revision: order, model } }
  const refresh_client_menus = async () => {
    if (watcher === null) return; for (const client of server.client_list()) {
      const state = client_state(client); for (const key of state.orders.keys()) {
        if (typeof watcher.menu_dirty === 'function' && watcher.menu_dirty(key) !== true) continue; if (typeof watcher.menu_for !== 'function') continue; const model = await attempt(() => watcher.menu_for(key)); if (!(model instanceof Error) && model !== null && model !== undefined) send_menu(client, key, model) } } }
  const reply = (message, result = {}) => Object.freeze({ v: 1, type: 'reply', seq: message.seq ?? null, ok: true, ...result }); const failed = (message, error) => ({ ...reply(message), ok: false, error: error instanceof Error ? error.message : error }); const watcher_op = async (message, call) => {
    if (watcher === null) return failed(message, 'sni: bus unavailable'); const result = await attempt(call); return result instanceof Error ? failed(message, result) : { result } }
  const handler = async (client, frame) => {
    if (frame.kind !== 'json') return null; const message = frame.message; const state = client_state(client); if (message.type === 'hello' || message.type === 'context') {
      state.output = message.output ?? state.output; state.scaleMilli = message.scaleMilli ?? state.scaleMilli; state.panel = message.panel ?? state.panel; state.iconSize = message.iconSize ?? state.iconSize; state.needs_state = true; broadcast_state(false); return reply(message, {}) }
    if (message.type === 'resync') {
      state.needs_state = true; broadcast_state(false); return reply(message, { generation }) }
    if (message.type === 'icon_activate' || message.type === 'icon_secondary' || message.type === 'icon_context') {
      const fn = message.type === 'icon_activate' ? 'activate' : message.type === 'icon_secondary' ? 'secondary' : 'context'; const outcome = await watcher_op(message, () => watcher[fn](String(message.key ?? ''), Number(message.rootX) || 0, Number(message.rootY) || 0)); if (outcome.ok === false) return outcome; return reply(message, { result: outcome.result === undefined ? true : outcome.result }) }
    if (message.type === 'icon_scroll') {
      const outcome = await watcher_op(message, () => watcher.scroll(String(message.key ?? ''), Math.trunc(Number(message.delta) || 0), String(message.orientation ?? 'vertical'))); if (outcome.ok === false) return outcome; return reply(message, { result: outcome.result === undefined ? true : outcome.result }) }
    if (message.type === 'menu_open') {
      const key = String(message.key ?? ''); const model = watcher === null ? new Error('sni: bus unavailable') : await attempt(() => watcher.menu_for(key)); if (model instanceof Error) return failed(message, model); return reply(message, send_menu(client, key, model)) }
    if (message.type === 'menu_close') {
      const key = String(message.key ?? ''); state.menus.delete(key); state.orders.delete(key); state.revisions.delete(key); return reply(message, {}) }
    if (message.type === 'menu_action') {
      const key = String(message.key ?? ''); const outcome = await watcher_op(message, () => watcher.select(key, String(message.action ?? ''))); if (outcome.ok === false) return outcome; const model = await attempt(() => watcher.menu_for(key)); if (!(model instanceof Error)) return reply(message, { result: outcome.result, ...send_menu(client, key, model) }); return reply(message, { result: outcome.result }) }
    if (message.type === 'menu_about_to_show') {
      const key = String(message.key ?? ''); const node = Math.trunc(Number(message.nodeId) || 0); const outcome = await watcher_op(message, () => watcher.menu_about_to_show(key, node)); if (outcome.ok === false) return outcome; const model = await attempt(() => watcher.menu_for(key)); if (!(model instanceof Error)) return reply(message, { result: outcome.result, ...send_menu(client, key, model) }); return reply(message, { result: outcome.result }) }
    if (message.type === 'summary') return reply(message, { items: snapshot_of(watcher).items }); return failed(message, `sni: unknown message ${message.type}`) }
  server = await create_ipc_server({
    path: socket_path,
    fd,
    on_client: (client) => {
      client.context = { sent_icons: new Set(), menus: new Map(), revisions: new Map(), orders: new Map(), needs_state: true }
      send_to_client(server.state, client, { v: 1, type: 'welcome', service: 'sni', generation }); broadcast_state(false) },
    on_message: handler,
    on_close: (client) => {
      client.context.menus?.clear?.() }, }).catch(the_error)
  if (server instanceof Error) return server; const ensure_bus = async () => {
    if (watcher !== null) return true; const now = Date.now(); if (now < next_bus_attempt) return false; const connected = bus ?? await attempt(() => (options.connect_bus ? options.connect_bus() : connect_bus())); if (connected instanceof Error) {
      failures += 1; next_bus_attempt = Date.now() + retry_delay(failures); return false }
    bus = connected; const created = options.watcher_factory
      ? options.watcher_factory({ bus, icon_target: target, icon_resolver, milli: options.milli, icon_theme: options.icon_theme })
      : create_watcher({
        bus, icon_target: target, icon_resolver, milli: options.milli,
        icon_theme: options.icon_theme, icon_color: options.icon_color, })
    const started = await attempt(() => created.start()); if (started instanceof Error) {
      log(`watcher start failed: ${started.message}`); bus = null; watcher = null; failures += 1; next_bus_attempt = Date.now() + retry_delay(failures); return false }
    watcher = created; failures = 0; next_bus_attempt = 0; last_key = null; broadcast_state(true); return true }
  const tick = async () => {
    if (closed) return; if (bus !== null && bus.connected === false) {
      await attempt(() => watcher?.stop?.()).catch(noop); await attempt(() => bus?.close?.()).catch(noop); watcher = null; bus = null; next_bus_attempt = 0; broadcast_state(true) }
    if (watcher === null) await ensure_bus(); if (bus !== null && typeof bus.pump === 'function') await attempt(() => bus.pump()).catch(noop); if (watcher !== null) {
      await refresh_client_menus(); broadcast_state(false) } }
  const status = () => ({
    service: 'sni', connected: watcher !== null, generation, seq,
    items: watcher === null ? 0 : watcher.items().length,
    clients: server.clients(), control: socket_path, })
  const handle = {
    service: 'sni',
    server,
    get watcher() { return watcher },
    get bus() { return bus },
    get generation() { return generation },
    get closed() { return closed },
    status, tick,
    broadcast_state: (force = false) => broadcast_state(force),
    close: async () => {
      if (closed) return true; closed = true; await server.close().catch(noop); if (watcher !== null && typeof watcher.stop === 'function') await attempt(() => watcher.stop()).catch(noop); if (bus !== null && typeof bus.close === 'function') await attempt(() => bus.close()).catch(noop); watcher = null; bus = null; return true }, }
  await ensure_bus(); if (typeof ctx.status === 'function') {
    const value = status(); ctx.status(value.connected ? `sni ready; ${value.items} items; ${value.clients} clients` : 'sni degraded: no bus') }
  if (typeof ctx.ready === 'function') ctx.ready(); return handle }
export const run_sni = async (ctx = {}, options = {}) => {
  const deps = ctx.deps !== null && typeof ctx.deps === 'object' ? ctx.deps : {}
  const options_map = options !== undefined && options !== null && Object.keys(options).length > 0 ? options : deps; const handle = await start_sni(ctx, options_map); if (handle instanceof Error) throw handle; try {
    const signal = ctx.signal; if (signal === undefined || signal === null) {
      for (;;) {
        await handle.tick(); await sleep(WAIT_MS) } }
    const stopped = wait_signal(signal); let live = true; const loop = (async () => {
      while (live && !handle.closed) {
        await handle.tick().catch(noop); if (!live || handle.closed) break; await sleep(WAIT_MS) } })()
    await stopped; live = false; await loop.catch(noop); return 0 } finally {
    await handle.close() } }

// tray-sni-m1 — full StatusNotifierItem properties, targeted refresh merge,
// icon theme resolution, overlay/attention composition and the dual watcher's
// host registration and owner bookkeeping, all on a fake bus.

const variant = (value, signature = 's') => ({ signature, value })
const props_of = (entries) => new Map(Object.entries(entries).map(([name, value]) => [name, variant(value)]))
const argb = (a, r, g, b) => Uint8Array.from([a, r, g, b])
const pixmap = (width, height, pixel) => {
  const bytes = new Uint8Array(width * height * 4)
  for (let at = 0; at < bytes.length; at += 4) bytes.set(pixel, at)
  return [width, height, bytes]
}

const create_bus = ({ owners = new Map(), properties = new Map(), replies = new Map() } = {}) => {
  const calls = []
  const sent = []
  const emitted = []
  const names = []
  const handlers = []
  const gets = new Map()
  const box = { fail: false }
  const bus = {
    unique_name: ':1.1',
    calls,
    sent,
    emitted,
    names,
    gets,
    box,
    async call(request) {
      calls.push(request)
      if (request.member === 'GetNameOwner') {
        const owner = owners.get(request.body?.[0])
        return owner === undefined ? new Error('fake: no owner') : [owner]
      }
      const reply = replies.get(`${request.interface}.${request.member}`)
      return reply === undefined ? new Error(`fake: no reply for ${request.member}`) : reply(request)
    },
    async get_all_properties(request) {
      calls.push({ ...request, member: 'GetAll' })
      gets.set(request.destination, (gets.get(request.destination) ?? 0) + 1)
      if (box.fail) return new Error('fake: bus down')
      const value = properties.get(`${request.destination}${request.path}`)
      return value === undefined ? new Error('fake: no properties') : value
    },
    on(rule, handler) {
      const entry = { rule, handler }
      handlers.push(entry)
      return () => {
        const at = handlers.indexOf(entry)
        if (at >= 0) handlers.splice(at, 1)
      }
    },
    async request_name(name) {
      names.push(name)
      return { code: 1 }
    },
    async release_name(name) {
      names.push(`-${name}`)
      return { code: 1 }
    },
    send(fields) {
      sent.push(fields)
    },
    emit(fields) {
      emitted.push(fields)
    },
    async pump() {
      return 0
    },
    async deliver(message) {
      const full = { type: 'signal', ...message }
      for (const entry of [...handlers]) {
        if (entry.rule.interface !== undefined && entry.rule.interface !== full.interface) continue
        if (entry.rule.member !== undefined && entry.rule.member !== full.member) continue
        if (entry.rule.path !== undefined && entry.rule.path !== full.path) continue
        await entry.handler(full)
      }
    },
  }
  return bus
}

const full_props = (extra = {}) =>
  props_of({
    Category: 'Communications',
    Id: 'chat',
    Title: 'Chat',
    Status: 'Active',
    WindowId: 42,
    IconName: 'chat',
    IconThemePath: '/theme',
    IconPixmap: [pixmap(1, 1, argb(255, 255, 0, 0))],
    OverlayIconName: 'badge',
    OverlayIconPixmap: [pixmap(1, 1, argb(255, 0, 0, 255))],
    AttentionIconName: 'flash',
    AttentionIconPixmap: [pixmap(1, 1, argb(255, 0, 255, 0))],
    AttentionMovieName: 'flash.webm',
    ToolTip: ['tip', [pixmap(1, 1, argb(255, 10, 20, 30))], 'Tool title', 'Tool body'],
    Menu: '/MenuBar',
    ItemIsMenu: true,
    XAyatanaLabel: 'Chat label',
    XAyatanaOrderingIndex: 7,
    ...extra,
  })

export { argb, create_bus, full_props, pixmap, props_of, variant }

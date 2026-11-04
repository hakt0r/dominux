// nav — expansion is provider-owned state. Actions that open, close or step
// back through one sub-menu never reach PipeWire.

const BACK = 'audio:back'
const COLLAPSE = 'audio:collapse'
const DEVICES = 'audio:devices'
const STREAM = /^audio:more:(\d+)$/
const NODE = /^audio:more-node:(\d+)$/
const DEVICE = /^audio:more-device:(\d+)$/
const PROFILES = /^audio:device-profiles:(\d+)$/
const PORTS = /^audio:device-ports:(\d+)$/
const SUBVIEW = /^device:(\d+):(?:profiles|ports)$/
const CONTEXT = /^device:(\d+)$/
const TARGETS = Object.freeze([
  [STREAM, 'stream:'],
  [NODE, 'node:'],
  [DEVICE, 'device:'],
  [PROFILES, (id) => `device:${id}:profiles`],
  [PORTS, (id) => `device:${id}:ports`],
])

const toggle = (current, target) => (current === target ? '' : target)
const matched = (action) =>
  TARGETS.map(([pattern, make]) => [pattern.exec(action), make]).find(([match]) => match !== null) ?? null

const parent_of = (expanded) => {
  const sub = SUBVIEW.exec(expanded)
  if (sub !== null) return `device:${sub[1]}`
  return CONTEXT.test(expanded) ? 'devices' : ''
}

const target_of = (action) => {
  const entry = matched(action)
  if (entry === null) return null
  const [match, make] = entry
  return typeof make === 'function' ? make(match[1]) : `${make}${match[1]}`
}

export const next_expansion = (expanded, action) => {
  if (action === COLLAPSE) return ''
  if (action === BACK) return parent_of(expanded)
  if (action === DEVICES) return toggle(expanded, 'devices')
  const target = target_of(action)
  return target === null ? null : toggle(expanded, target)
}

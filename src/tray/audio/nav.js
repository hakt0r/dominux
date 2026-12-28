const BACK = 'audio:back'
const COLLAPSE = 'audio:collapse'
const DEVICES = 'audio:devices'
const TARGETS = Object.freeze([
  [/^audio:more:(\d+)$/, 'stream:'],
  [/^audio:more-node:(\d+)$/, 'node:'],
  [/^audio:more-device:(\d+)$/, 'device:'],
  [/^audio:device-profiles:(\d+)$/, (id) => `device:${id}:profiles`],
  [/^audio:device-ports:(\d+)$/, (id) => `device:${id}:ports`],
])
const toggle = (current, target) => current === target ? '' : target
const parent_of = (expanded) => {
  const sub = /^device:(\d+):(?:profiles|ports)$/.exec(expanded)
  if (sub !== null) return `device:${sub[1]}`
  return /^device:(\d+)$/.test(expanded) ? 'devices' : ''
}
export const next_expansion = (expanded, action) => {
  if (action === COLLAPSE) return ''
  if (action === BACK) return parent_of(expanded)
  if (action === DEVICES) return toggle(expanded, 'devices')
  for (const [pattern, make] of TARGETS) {
    const match = pattern.exec(action)
    if (match === null) continue
    return toggle(expanded, typeof make === 'function' ? make(match[1]) : `${make}${match[1]}`)
  }
  return null
}

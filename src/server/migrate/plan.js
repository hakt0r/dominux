// plan — decide what a destination can take verbatim, rebuild, or must admit it
// lost. A resource is classified from its snapshot payload alone.

export const MIGRATABLE = 'migratable'
export const RECREATE = 'recreate'
export const LOST = 'lost'

const BY_TYPE = new Map([
  ['window', MIGRATABLE],
  ['gc', MIGRATABLE],
  ['colormap', MIGRATABLE],
  ['cursor', MIGRATABLE],
  ['font', MIGRATABLE],
  ['picture', MIGRATABLE],
  ['glyphset', MIGRATABLE],
  ['region', MIGRATABLE],
  ['damage', MIGRATABLE],
  ['fence', LOST],
  ['segment', LOST],
])

const has_pixels = (resource) =>
  resource.payload?.pixels instanceof Uint8Array && resource.payload.pixels.length > 0



const classify_pixmap = (resource) =>
  has_pixels(resource)
    ? { status: MIGRATABLE, reason: 'pixels captured' }
    : { status: RECREATE, reason: 'pixels unavailable' }

const classify_counter = (resource) =>
  resource.payload?.system === true
    ? { status: RECREATE, reason: 'system counter is rebuilt' }
    : { status: MIGRATABLE, reason: 'client counter value' }

const classify = (resource) => {
  if (resource.type === 'pixmap') return classify_pixmap(resource)
  if (resource.type === 'counter') return classify_counter(resource)
  const status = BY_TYPE.get(resource.type)
  if (status === LOST) return { status, reason: 'fd-backed or GPU-backed handle' }
  if (status === MIGRATABLE) return { status, reason: 'plain state' }
  return { status: RECREATE, reason: 'unknown record type' }
}

const entry_of = (resource) => ({
  id: resource.id,
  type: resource.type,
  owner: resource.owner,
  ...classify(resource),
})

const count_of = (entries) => entries.reduce((counts, entry) => {
  counts[entry.status] += 1
  return counts
}, { [MIGRATABLE]: 0, [RECREATE]: 0, [LOST]: 0 })

const client_warnings = (clients) =>
  (clients ?? []).flatMap((client) => {
    const warnings = []
    if (client.outFds > 0) warnings.push(`client ${client.id}: ${client.outFds} queued fd(s) are lost`)
    if (client.inFds > 0) warnings.push(`client ${client.id}: ${client.inFds} unread fd(s) are lost`)
    if (client.local === true) warnings.push(`client ${client.id}: server-local selection bridge is lost`)
    return warnings
  })

const input_warnings = (input) => {
  const count = input?.grabs?.pendingCount ?? 0
  return count > 0 ? [`${count} frozen pointer event(s) are discarded`] : []
}

const wayland_warnings = (wayland) =>
  wayland === true ? ['Wayland surfaces are connection-scoped and require a warm reconnect'] : []

export const build_plan = (snapshot) => {
  const entries = (snapshot.resources ?? []).map(entry_of)
  return {
    entries,
    counts: count_of(entries),
    warnings: [
      ...client_warnings(snapshot.clients),
      ...input_warnings(snapshot.input),
      ...wayland_warnings(snapshot.wayland),
    ],
  }
}

const status_count = (plan, status) =>
  plan.entries.filter((entry) => entry.status === status).length

const lost_lines = (plan) =>
  plan.entries.filter((entry) => entry.status === LOST)
    .map((entry) => `  lost   ${entry.type} 0x${entry.id.toString(16)}: ${entry.reason}`)

const recreate_lines = (plan) =>
  plan.entries.filter((entry) => entry.status === RECREATE)
    .map((entry) => `  rebuild ${entry.type} 0x${entry.id.toString(16)}: ${entry.reason}`)

export const format_report = (plan) => [
  `migration plan: ${status_count(plan, MIGRATABLE)} migratable, ` +
  `${status_count(plan, RECREATE)} rebuild, ${status_count(plan, LOST)} lost`,
  ...lost_lines(plan),
  ...recreate_lines(plan),
  ...plan.warnings.map((warning) => `  warning ${warning}`),
].join('\n')

const DEFAULT_TTL_MS = 5000

const updated_of = (record) => Number(record?.updatedAt) || 0

export const fresh = (record, at = Date.now(), ttlMs = DEFAULT_TTL_MS) =>
  record !== null && record !== undefined && updated_of(record) > 0 && at - updated_of(record) <= ttlMs

export const find_server = (records, at = Date.now(), ttlMs = DEFAULT_TTL_MS) =>
  records.find((record) => record.kind === 'server' && fresh(record, at, ttlMs)) ?? null

export const find_overlay = (records) =>
  records.find((record) => record.kind === 'overlay') ?? null

export const bars_for = (records, at = Date.now(), ttlMs = DEFAULT_TTL_MS) =>
  records
    .filter((record) => record.kind === 'bar' && fresh(record, at, ttlMs))
    .sort((left, right) => Number(right.primary === true) - Number(left.primary === true) || String(left.output).localeCompare(String(right.output)))

export const head_of = (server) => {
  if (server === null || !Array.isArray(server.heads)) return null
  return server.heads.find((head) => head.primary === true && head.live !== false) ??
    server.heads.find((head) => head.live !== false) ?? server.heads[0] ?? null
}

export const summarize = (records, at = Date.now(), ttlMs = DEFAULT_TTL_MS) => {
  const server = find_server(records, at, ttlMs)
  const bars = bars_for(records, at, ttlMs)
  const overlay = find_overlay(records)
  const head = head_of(server)
  return { at, server, bars, overlay, head, stale: !!server && !fresh(server, at, ttlMs) }
}

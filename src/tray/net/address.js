// address — reads IPv4 and IPv6 out of NetworkManager config maps and formats
// one compact dual-stack line. NM exposes the modern `AddressData` and the
// legacy `Addresses` tuple; both arrive as variants from GetAll and plain
// values from GetSettings, so every helper unwraps whichever it is given.

const text = (value) => String(value ?? '')
const list = (value) => (Array.isArray(value) ? value : [])
const number = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0)
const unwrap = (value) =>
  value !== null && typeof value === 'object' && 'signature' in value && 'value' in value ? value.value : value
const prop = (properties, name) => (properties instanceof Map ? unwrap(properties.get(name)) : undefined)
const first = (value) => list(value)[0]
const field = (entry, name) => prop(entry instanceof Map ? entry : new Map(), name)

const with_prefix = (address, prefix) => {
  const value = text(address)
  const length = Number(prefix)
  if (value === '') return ''
  return Number.isFinite(length) && length > 0 ? `${value}/${length}` : value
}

const ip4_text = (value) => {
  const bits = number(value)
  return [bits & 255, (bits >>> 8) & 255, (bits >>> 16) & 255, (bits >>> 24) & 255].join('.')
}

const ip6_groups = (bytes) => {
  const source = bytes instanceof Uint8Array ? bytes : Uint8Array.from(list(bytes))
  const groups = []
  for (let index = 0; index < 16; index += 2) {
    groups.push((((source[index] ?? 0) << 8) | (source[index + 1] ?? 0)).toString(16))
  }
  return groups
}

const zero_run = (groups) => {
  let best = { start: -1, length: 0 }
  let start = -1
  groups.forEach((group, index) => {
    start = group === '0' ? (start < 0 ? index : start) : -1
    const length = start < 0 ? 0 : index - start + 1
    if (length > best.length) best = { start, length }
  })
  return best
}

const ip6_text = (bytes) => {
  const groups = ip6_groups(bytes)
  const run = zero_run(groups)
  if (run.length < 2) return groups.join(':')
  const head = groups.slice(0, run.start).join(':')
  const tail = groups.slice(run.start + run.length).join(':')
  return `${head}::${tail}`
}

const data_text = (entry) => with_prefix(field(entry, 'address'), field(entry, 'prefix'))

const legacy_text = (entry, family) => {
  if (!Array.isArray(entry) || entry.length === 0) return ''
  const address = family === 'ipv6' ? ip6_text(entry[0]) : ip4_text(entry[0])
  return with_prefix(address, entry[1])
}

export const address_text = (properties, family) => {
  const data = first(prop(properties, 'AddressData') ?? prop(properties, 'address-data'))
  const modern = data === undefined ? '' : data_text(data)
  if (modern !== '') return modern
  const legacy = first(prop(properties, 'Addresses') ?? prop(properties, 'addresses'))
  return legacy === undefined ? '' : legacy_text(legacy, family)
}

const dns_value = (value) => {
  if (typeof value === 'string') return value
  if (value instanceof Uint8Array) return ip6_text(value)
  if (value instanceof Map) return text(field(value, 'address'))
  return Number.isFinite(Number(value)) ? ip4_text(value) : ''
}

export const dns_text = (properties) => {
  const data = list(prop(properties, 'dns-data') ?? prop(properties, 'DnsData') ?? prop(properties, 'NameserverData'))
  const servers = data.length > 0 ? data : list(prop(properties, 'dns') ?? prop(properties, 'Nameservers'))
  return servers.map(dns_value).filter((entry) => entry !== '').join(' ')
}

export const gateway_text = (properties) => text(prop(properties, 'gateway') ?? prop(properties, 'Gateway'))

export const family_of = (properties, family) => ({
  method: text(prop(properties, 'method') ?? prop(properties, 'Method')) || 'auto',
  address: address_text(properties, family),
  gateway: gateway_text(properties),
  dns: dns_text(properties),
})

const bare = (value) => text(value).split('/')[0]

export const compact = (ip4, ip6) =>
  [ip4, ip6].map(bare).filter((value) => value !== '').join(' · ')

export const parse_cidr = (value, fallback) => {
  const [address, prefix] = text(value).trim().split('/')
  if (address === '') return null
  const length = Number(prefix)
  return { address, prefix: Number.isFinite(length) && length > 0 ? length : fallback }
}

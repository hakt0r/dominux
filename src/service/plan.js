const definition_of = (entry) => (entry?.definition !== undefined ? entry.definition : entry)
const name_of = (entry) => definition_of(entry)?.name ?? entry?.name ?? null,
  list_of = (value) => (Array.isArray(value) ? value : [])
const scope_of = (entry) => definition_of(entry)?.scope ?? 'session'
const collection_of = (value) => {
  if (Array.isArray(value)) return value
  return value !== null && typeof value === 'object' ? Object.values(value) : []
}
const index_entries = (entries) => {
  const by_name = new Map(), by_tag = new Map()
  for (const entry of entries) {
    const definition = definition_of(entry), name = name_of(entry)
    if (typeof name !== 'string') continue
    by_name.set(name, entry)
    for (const tag of list_of(definition?.provides)) {
      if (!by_tag.has(tag)) by_tag.set(tag, [])
      by_tag.get(tag).push(name)
    }
  }
  return { by_name, by_tag }
}
const resolve_target = (dep, unit_scope, active_index, known_index) => {
  if (dep.endsWith('.target')) return { kind: 'external', name: dep }
  const providers = known_index.by_tag.get(dep) ?? [],
    provider = known_index.by_name.has(dep)
      ? dep
      : providers.find((name) => active_index.by_name.has(name)) ?? providers[0] ?? null
  if (provider === null) return { kind: 'unknown', name: dep }
  if (scope_of(known_index.by_name.get(provider)) !== unit_scope) return { kind: 'cross-scope', name: provider }
  if (!active_index.by_name.has(provider)) return { kind: 'inactive', name: provider }
  return { kind: 'active', name: provider }
}
const add_edge = (edges, from, to) => {
  if (from === null || to === null || from === to) return
  if (!edges.has(`${from}->${to}`)) edges.set(`${from}->${to}`, { from, to })
}
const collect_edge = (unit, field, dep, active_index, known_index, edges, deps, errors) => {
  const target = resolve_target(dep, unit.definition.scope, active_index, known_index)
  if (target.kind === 'unknown') {
    errors.push({
      field: `units.${unit.name}.${field}`,
      message: `unknown dependency ${dep}`,
      code: 'unknown-dependency',
    })
    return
  }
  if (target.kind === 'external' || target.kind === 'cross-scope') return
  if (target.kind === 'inactive') {
    if (field === 'requires') {
      errors.push({
        field: `units.${unit.name}.requires`,
        message: `dependency ${dep} is not enabled`,
        code: 'dependency-disabled',
      })
    }
    return
  }
  if (field === 'before') add_edge(edges, `service:${unit.name}`, `service:${target.name}`)
  else add_edge(edges, `service:${target.name}`, `service:${unit.name}`)
  deps[field].push(target.name)
}
const find_cycle = (remaining, adjacency) => {
  const remaining_set = new Set(remaining), state = new Map(), path = []
  const visit = (id) => {
    state.set(id, 'visiting')
    path.push(id)
    for (const next of adjacency.get(id) ?? []) {
      if (!remaining_set.has(next)) continue
      if (state.get(next) === 'visiting') return [...path.slice(path.indexOf(next)), next]
      if (state.has(next)) continue
      const found = visit(next)
      if (found !== null) return found
    }
    path.pop()
    state.set(id, 'done')
    return null
  }
  for (const id of remaining) {
    if (state.has(id)) continue
    const found = visit(id)
    if (found !== null) return found
  }
  return remaining
}
const topo_sort = (nodes, edges) => {
  const indegree = new Map(nodes.map((node) => [node.id, 0])),
    adjacency = new Map(nodes.map((node) => [node.id, new Set()]))
  for (const edge of edges.values()) {
    if (!indegree.has(edge.from) || !indegree.has(edge.to)) continue
    adjacency.get(edge.from).add(edge.to)
    indegree.set(edge.to, indegree.get(edge.to) + 1)
  }
  const by_id = new Map(nodes.map((node) => [node.id, node])),
    ready = nodes.filter((node) => indegree.get(node.id) === 0),
    done = new Set(),
    order = []
  while (ready.length > 0) {
    ready.sort((left, right) => left.order - right.order)
    const node = ready.shift()
    done.add(node.id)
    order.push(node)
    for (const next of adjacency.get(node.id)) {
      indegree.set(next, indegree.get(next) - 1)
      if (indegree.get(next) === 0) ready.push(by_id.get(next))
    }
  }
  return { order, remaining: nodes.filter((node) => !done.has(node.id)), adjacency }
}
const build_nodes = (list, edges) => {
  const nodes = []
  for (const [index, entry] of list.entries()) {
    const definition = definition_of(entry), name = name_of(entry)
    if (typeof name !== 'string' || definition === undefined || definition === null) continue
    const sockets = list_of(definition.sockets)
    if (sockets.length > 0) {
      nodes.push({
        id: `socket:${name}`,
        kind: 'socket',
        name: `${name}.socket`,
        service: name,
        sockets,
        order: index * 2,
      })
      add_edge(edges, `socket:${name}`, `service:${name}`)
    }
    nodes.push({ id: `service:${name}`, kind: 'service', name, order: index * 2 + 1 })
  }
  return nodes
}
const build_units = (list, active_index, known_index, edges) => {
  const deps_by_name = new Map(), errors = []
  for (const entry of list) {
    const definition = definition_of(entry), name = name_of(entry)
    if (typeof name !== 'string' || definition === undefined || definition === null) continue
    const deps = { requires: [], wants: [], after: [], before: [] }, unit = { name, definition }
    for (const field of ['requires', 'wants', 'after', 'before']) {
      for (const dep of list_of(definition[field])) {
        collect_edge(unit, field, dep, active_index, known_index, edges, deps, errors)
      }
    }
    deps_by_name.set(name, deps)
    for (const dep of list_of(definition.conflicts)) {
      if (resolve_target(dep, definition.scope, active_index, known_index).kind === 'active') {
        errors.push({ field: `units.${name}.conflicts`, message: `conflicts with ${dep}`, code: 'conflict' })
      }
    }
  }
  return { deps_by_name, errors }
}
const plan_items = (order) =>
  order.map((
    node,
  ) => (node.kind === 'socket'
    ? { kind: 'socket', name: node.name, service: node.service, sockets: node.sockets }
    : { kind: 'service', name: node.name })
  )
export const build_plan = (entries, options = {}) => {
  const list = collection_of(entries),
    active_index = index_entries(list),
    known_index = index_entries([...collection_of(options.known), ...list])
  const edges = new Map(), nodes = build_nodes(list, edges)
  const { deps_by_name, errors } = build_units(list, active_index, known_index, edges)
  if (errors.length > 0) return { ok: false, errors, warnings: [], order: [], items: [], units: {} }
  const sorted = topo_sort(nodes, edges)
  if (sorted.remaining.length > 0) {
    const cycle = find_cycle(sorted.remaining.map((node) => node.id), sorted.adjacency)
      .map((id) => String(id).replace(/^(service|socket):/, ''))
    const message = `dependency cycle: ${cycle.join(' -> ')}`
    return {
      ok: false,
      errors: [{ code: 'cycle', field: 'plan', message, cycle }],
      warnings: [],
      order: [],
      items: [],
      units: {},
    }
  }
  const items = plan_items(sorted.order),
    order = items.filter((item) => item.kind === 'service').map((item) => item.name),
    units = {}
  for (const name of order) {
    const entry = active_index.by_name.get(name),
      definition = definition_of(entry),
      base = entry?.definition !== undefined ? entry : {}
    units[name] = { ...base, name, definition, deps: deps_by_name.get(name) }
  }
  return { ok: true, order, items, units, edges: [...edges.values()], errors: [], warnings: [] }
}

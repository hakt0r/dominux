import { INTROSPECTABLE, OBJECT_MANAGER, PROPERTIES, ROOT_PATH } from './names.js'
const skip_type = (signature, at) => {
  const code = signature[at]
  if (code === undefined) return -1
  if (code === 'a') return skip_type(signature, at + 1)
  if (code === '(') {
    let index = at + 1
    while (signature[index] !== ')') {
      if (index >= signature.length) return -1
      index = skip_type(signature, index)
      if (index < 0) return -1
    }
    return index + 1
  }
  if (code === '{') {
    let index = skip_type(signature, at + 1)
    if (index < 0) return -1
    index = skip_type(signature, index)
    if (index < 0 || signature[index] !== '}') return -1
    return index + 1
  }
  return at + 1
}
const split_signature = (signature) => {
  const types = []
  let index = 0
  while (index < signature.length) {
    const next = skip_type(signature, index)
    if (next < 0) return types
    types.push(signature.slice(index, next))
    index = next
  }
  return types
}
const args = (signature, direction) =>
  split_signature(signature ?? '').map((type) => `<arg direction="${direction}" type="${type}"/>`).join('')
const method_xml = (name, def) => `<method name="${name}">${args(def.in, 'in')}${args(def.out, 'out')}</method>`
const signal_xml = (name, def) => `<signal name="${name}">${args(def.signature, 'out')}</signal>`
const property_xml = (name, def) =>
  `<property name="${name}" type="${def.signature}" access="${typeof def.set === 'function' ? 'readwrite' : 'read'}"/>`
const interface_xml = (name, def) => {
  const entries = (section) => Object.entries(def[section] ?? {})
  const body = [
    ...entries('properties').map(([key, value]) => property_xml(key, value)),
    ...entries('methods').map(([key, value]) => method_xml(key, value)),
    ...entries('signals').map(([key, value]) => signal_xml(key, value)),
  ].join('')
  return `<interface name="${name}">${body}</interface>`
}
const STANDARD_PROPERTIES = {
  properties: {},
  methods: { Get: { in: 'ss', out: 'v' }, GetAll: { in: 's', out: 'a{sv}' }, Set: { in: 'ssv', out: '' } },
  signals: { PropertiesChanged: { signature: 'sa{sv}as' } },
}
const STANDARD_INTROSPECT = { properties: {}, methods: { Introspect: { in: '', out: 's' } }, signals: {} }
const STANDARD_OBJECT_MANAGER = {
  properties: {},
  methods: { GetManagedObjects: { in: '', out: 'a{oa{sa{sv}}}' } },
  signals: { InterfacesAdded: { signature: 'oa{sa{sv}}' }, InterfacesRemoved: { signature: 'oas' } },
}
const object_definitions = (path, tree) => {
  const definitions = []
  for (const iface of tree.iface_names(path)) {
    const def = tree.definition(path, iface)
    if (def !== null) definitions.push([iface, def])
  }
  if (!definitions.some(([name]) => name === PROPERTIES)) definitions.push([PROPERTIES, STANDARD_PROPERTIES])
  if (!definitions.some(([name]) => name === INTROSPECTABLE)) definitions.push([INTROSPECTABLE, STANDARD_INTROSPECT])
  return definitions
}
export const introspect_xml = (path, tree) => {
  const definitions = path === ROOT_PATH
    ? [[OBJECT_MANAGER, STANDARD_OBJECT_MANAGER], [INTROSPECTABLE, STANDARD_INTROSPECT]]
    : object_definitions(path, tree)
  const interfaces = definitions.map(([name, def]) => interface_xml(name, def)).join('')
  const children = tree.children(path).map((name) => `<node name="${name}"/>`).join('')
  return `<node>${interfaces}${children}</node>`
}

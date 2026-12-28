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

export const split_signature = (signature) => {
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

const arg_xml = (signature, direction) =>
  split_signature(signature ?? '').map((type) => `<arg direction="${direction}" type="${type}"/>`).join('')

const method_xml = (name, definition) =>
  `<method name="${name}">${arg_xml(definition.in, 'in')}${arg_xml(definition.out, 'out')}</method>`

const signal_xml = (name, definition) =>
  `<signal name="${name}">${arg_xml(definition.signature, 'out')}</signal>`

const property_xml = (name, definition) => {
  const access = typeof definition.set === 'function' ? 'readwrite' : 'read'
  return `<property name="${name}" type="${definition.signature}" access="${access}"/>`
}

const interface_xml = (name, definition) => {
  const properties = Object.entries(definition.properties ?? {}).map(([key, value]) => property_xml(key, value))
  const methods = Object.entries(definition.methods ?? {}).map(([key, value]) => method_xml(key, value))
  const signals = Object.entries(definition.signals ?? {}).map(([key, value]) => signal_xml(key, value))
  return `<interface name="${name}">${properties.join('')}${methods.join('')}${signals.join('')}</interface>`
}

const STANDARD_PROPERTIES = Object.freeze({
  properties: {},
  methods: {
    Get: { in: 'ss', out: 'v' },
    GetAll: { in: 's', out: 'a{sv}' },
    Set: { in: 'ssv', out: '' },
  },
  signals: {
    PropertiesChanged: { signature: 'sa{sv}as' },
  },
})

const STANDARD_INTROSPECT = Object.freeze({
  properties: {},
  methods: { Introspect: { in: '', out: 's' } },
  signals: {},
})

const STANDARD_OBJECT_MANAGER = Object.freeze({
  properties: {},
  methods: { GetManagedObjects: { in: '', out: 'a{oa{sa{sv}}}' } },
  signals: {
    InterfacesAdded: { signature: 'oa{sa{sv}}' },
    InterfacesRemoved: { signature: 'oas' },
  },
})

const root_definitions = () => [
  [OBJECT_MANAGER, STANDARD_OBJECT_MANAGER],
  [INTROSPECTABLE, STANDARD_INTROSPECT],
]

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

const definitions_for = (path, tree) => (path === ROOT_PATH ? root_definitions() : object_definitions(path, tree))

export const introspect_xml = (path, tree) => {
  const interfaces = definitions_for(path, tree).map(([name, def]) => interface_xml(name, def))
  const children = tree.children(path).map((name) => `<node name="${name}"/>`)
  return `<node>${interfaces.join('')}${children.join('')}</node>`
}

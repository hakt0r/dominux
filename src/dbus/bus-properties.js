import { PROPERTIES_INTERFACE, variant_of } from './bus-support.js'
const properties_call = (call, options, member, signature, body) =>
  call({
    destination: options.destination,
    path: options.path,
    interface: PROPERTIES_INTERFACE,
    member,
    signature,
    body,
    timeout: options.timeout,
  })
export const get_property = async (call, options) => {
  const reply = await properties_call(call, options, 'Get', 'ss', [options.interface, options.name])
  if (reply instanceof Error) return reply
  const variant = reply[0]
  return variant && typeof variant === 'object' ? variant.value : variant
}
export const set_property = async (call, options) => {
  const variant = variant_of(options)
  if (variant === null) return new Error('dbus: set_property needs a signature')
  const reply = await properties_call(call, options, 'Set', 'ssv', [options.interface, options.name, variant])
  return reply instanceof Error ? reply : undefined
}
export const get_all_properties = async (call, options) => {
  const reply = await properties_call(call, options, 'GetAll', 's', [options.interface])
  if (reply instanceof Error) return reply
  const properties = reply[0]
  return properties instanceof Map
    ? new Map([...properties].map(([name, variant]) => [name, variant?.value ?? variant]))
    : properties
}

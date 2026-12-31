import { noop, the_error } from '../async.js'
import { variant } from '../tray/value.js'
import { WIFI_SECURITY } from './profiles.js'
export const AGENT_MANAGER_IFACE = 'org.freedesktop.NetworkManager.AgentManager'
export const AGENT_MANAGER_PATH = '/org/freedesktop/NetworkManager/AgentManager'
export const SECRET_AGENT_IFACE = 'org.freedesktop.NetworkManager.SecretAgent'
export const SECRET_AGENT_PATH = '/org/freedesktop/NetworkManager/SecretAgent'
export const AGENT_IDENTIFIER = 'dominux'
const NM = 'org.freedesktop.NetworkManager'
const UNKNOWN_METHOD = 'org.freedesktop.DBus.Error.UnknownMethod'
const psk_settings = (setting, psk) =>
  new Map([[setting, new Map([['psk', variant('s', psk)]])]])
export const create_secret_agent = ({
  bus = null,
  psk = '',
  setting_name = WIFI_SECURITY,
  identifier = AGENT_IDENTIFIER,
} = {}) => {
  let off = null
  const send = (fields) => Promise.resolve().then(() => bus.send(fields)).catch(noop)
  const reply = (message, signature = '', body = []) =>
    send({ type: 'method_return', destination: message.sender, replySerial: message.serial, signature, body })
  const reply_error = (message, errorName, reason) =>
    send({
      type: 'error',
      destination: message.sender,
      replySerial: message.serial,
      errorName,
      signature: 's',
      body: [reason],
    })
  const get_secrets = (message) => {
    const requested = String(message.body?.[2] ?? setting_name)
    const settings = requested === setting_name ? psk_settings(setting_name, psk) : new Map()
    return reply(message, 'a{sa{sv}}', [settings])
  }
  const handle = (message) => {
    if (message.member === 'GetSecrets') return get_secrets(message)
    if (message.member === 'CancelGetSecrets') return reply(message)
    if (message.member === 'SaveSecrets' || message.member === 'DeleteSecrets') return reply(message)
    return reply_error(message, UNKNOWN_METHOD, `${message.member} is not served`)
  }
  const register = () =>
    Promise.resolve().then(() => bus.call({
      destination: NM,
      path: AGENT_MANAGER_PATH,
      interface: AGENT_MANAGER_IFACE,
      member: 'Register',
      signature: 's',
      body: [identifier],
    })).catch(the_error)
  const stop = async () => {
    const result = await Promise.resolve().then(() => bus.call({
      destination: NM,
      path: AGENT_MANAGER_PATH,
      interface: AGENT_MANAGER_IFACE,
      member: 'Unregister',
      signature: '',
      body: [],
    })).catch(the_error)
    if (typeof off === 'function') off()
    off = null
    return result
  }
  const start = async () => {
    if (typeof bus?.on !== 'function' || typeof bus?.send !== 'function') {
      return new Error('NetworkManager: this bus cannot serve a secret agent')
    }
    try {
      off = bus.on(
        { type: 'method_call', path: SECRET_AGENT_PATH, interface: SECRET_AGENT_IFACE },
        handle,
      )
    } catch {
      off = null
    }
    if (typeof off !== 'function') return new Error('NetworkManager: could not expose the secret agent')
    const registered = await register()
    if (registered instanceof Error) {
      off()
      off = null
      return registered
    }
    return true
  }
  return Object.freeze({ start, stop, handle })
}

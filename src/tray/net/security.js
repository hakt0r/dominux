const DECODER = new TextDecoder()

const PRIVACY = 0x1
const PSK = 0x100
const ENTERPRISE = 0x200
const SAE = 0x400
const OWE = 0x800
const OWE_TM = 0x1000
const SUITE_B_192 = 0x2000

const ENTERPRISE_KINDS = new Set(['wpa2-enterprise', 'wpa3-enterprise'])

const KEY_MGMT_LABELS = Object.freeze({
  'wpa-psk': 'WPA2',
  sae: 'WPA3',
  owe: 'OWE',
  'wpa-eap': 'Enterprise',
  'ieee8021x': 'Enterprise',
  none: 'open',
})

const has = (flags, bit) => (flags & bit) !== 0
const secure = (label, kind, key_mgmt) => Object.freeze({ label, kind, key_mgmt })

export const decode_ssid = (value) => {
  if (value instanceof Uint8Array) return DECODER.decode(value)
  return typeof value === 'string' ? value : ''
}

const enterprise_flags = (flags) => has(flags, ENTERPRISE) || has(flags, SUITE_B_192)

export const security_of = (flags = 0, wpa_flags = 0, rsn_flags = 0) => {
  if (enterprise_flags(wpa_flags) || enterprise_flags(rsn_flags)) return enterprise(rsn_flags)
  if (has(rsn_flags, OWE) || has(rsn_flags, OWE_TM)) return secure('OWE', 'owe', 'owe')
  if (has(rsn_flags, SAE) && has(rsn_flags, PSK)) return secure('WPA2/WPA3', 'wpa2wpa3', 'sae')
  if (has(rsn_flags, SAE)) return secure('WPA3', 'wpa3', 'sae')
  if (has(rsn_flags, PSK)) return secure('WPA2', 'wpa2', 'wpa-psk')
  if (wpa_flags !== 0) return secure('WPA', 'wpa', 'wpa-psk')
  if (has(flags, PRIVACY) || rsn_flags !== 0) return secure('WEP', 'wep', 'none')
  return secure('open', 'open', null)
}

const enterprise = (rsn_flags) =>
  has(rsn_flags, SUITE_B_192)
    ? secure('WPA3-Enterprise', 'wpa3-enterprise', 'wpa-eap')
    : secure('WPA2-Enterprise', 'wpa2-enterprise', 'wpa-eap')

export const is_enterprise = (kind) => ENTERPRISE_KINDS.has(kind)

export const key_mgmt_label = (value) => {
  const key = String(value ?? '').toLowerCase()
  return KEY_MGMT_LABELS[key] ?? (key === '' ? 'open' : key)
}

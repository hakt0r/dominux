import { device_properties } from './devices.js'
import { STATUS } from './mgmt/events.js'

const REASONS = Object.freeze({
  0x05: 'org.bluez.Reason.Authentication',
  0x08: 'org.bluez.Reason.Timeout',
  0x13: 'org.bluez.Reason.Remote',
  0x16: 'org.bluez.Reason.Local',
})

export const reason_of = (code) => REASONS[Number(code)] ?? 'org.bluez.Reason.Unknown'

export const failure_reason = (status) =>
  status === STATUS.AUTH_FAILED || status === STATUS.REJECTED
    ? 'org.bluez.Reason.Authentication'
    : 'org.bluez.Reason.Unknown'

export const storable_device = (record) => {
  const properties = device_properties(record)
  const out = {
    address: record.address,
    address_type: record.address_type,
    name: record.name,
    alias: properties.Alias,
    icon: record.icon,
    class: record.class,
    paired: record.paired,
    bonded: record.bonded,
    trusted: record.trusted,
    blocked: record.blocked,
    legacy_pairing: record.legacy_pairing,
    services_resolved: record.services_resolved,
    uuids: record.uuids,
    last_seen: record.last_seen,
    alias_override: record.alias_override,
    alias_set: record.alias_set,
    wake_allowed: record.wake_allowed,
  }
  if (record.appearance !== null) out.appearance = record.appearance
  if (record.rssi !== null) out.rssi = record.rssi
  if (record.tx_power !== null) out.tx_power = record.tx_power
  if (record.battery !== null) out.battery = record.battery
  return out
}

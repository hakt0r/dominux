export const ETHERNET = 1
export const WIFI = 2
export const MODEM = 8
export const UNAVAILABLE = 20
// NM_DEVICE_INTERFACE_FLAG_CARRIER: modern NM has no separate Carrier property.
export const CARRIER_FLAG = 0x10000
export const ACTIVATING = 1
export const ACTIVATED = 2
export const DEACTIVATED = 4
const DEVICE_TYPES = new Map([
  [0, 'unknown'],
  [1, 'ethernet'],
  [2, 'wifi'],
  [5, 'bluetooth'],
  [8, 'modem'],
  [10, 'bond'],
  [11, 'vlan'],
  [13, 'bridge'],
  [14, 'generic'],
  [15, 'team'],
  [16, 'tun'],
  [23, 'ppp'],
  [29, 'wireguard'],
  [30, 'wifi-p2p'],
  [31, 'vrf'],
  [32, 'loopback'],
])
const DEVICE_STATES = new Map([
  [0, 'unknown'],
  [10, 'unmanaged'],
  [20, 'unavailable'],
  [30, 'disconnected'],
  [40, 'prepare'],
  [50, 'config'],
  [60, 'need-auth'],
  [70, 'ip-config'],
  [80, 'ip-check'],
  [90, 'secondaries'],
  [100, 'connected'],
  [110, 'deactivating'],
  [120, 'failed'],
])
const ACTIVE_STATES = new Map([[0, 'unknown'], [1, 'activating'], [2, 'activated'], [3, 'deactivating'], [
  4,
  'deactivated',
]])
export const type_name = (value) => DEVICE_TYPES.get(value) ?? 'device'
export const device_state_name = (value) => DEVICE_STATES.get(value) ?? 'unknown'
export const active_state_name = (value) => ACTIVE_STATES.get(value) ?? 'unknown'
export const band_of = (frequency) => {
  const mhz = Number(frequency)
  if (!Number.isFinite(mhz) || mhz <= 0) return ''
  if (mhz < 3000) return '2.4 GHz'
  return mhz < 5925 ? '5 GHz' : '6 GHz'
}

import { env } from 'rt:io'
import { connect } from '../dbus/bus.js'
// UPower, logind and BlueZ all live on the system bus, not the session one.
export const system_bus = () =>
  connect({ address: env('DBUS_SYSTEM_BUS_ADDRESS') || 'unix:path=/var/run/dbus/system_bus_socket' })

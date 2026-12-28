import { DXBT } from '../../../backend/bt.js'
import { as_bytes } from '../att/bytes.js'

const the_error = (error) => error
export const UHID_BUS_BLUETOOTH = 5

const fail = (message) => new Error(`uhid: ${message}`)

export const create_uhid_bridge = ({ native = null, bus = UHID_BUS_BLUETOOTH } = {}) => {
  let fd = null

  const call = async (name, ...args) => {
    if (native === null || typeof native?.[name] !== 'function') {
      return fail(`native ${name} is unavailable`)
    }
    return Promise.resolve().then(() => native[name](...args)).catch(the_error)
  }

  const checked = (result) => {
    if (result instanceof Error) return result
    if (typeof result === 'number' && result < 0) {
      const error = fail(`operation failed (${result})`)
      error.code = result
      return error
    }
    return null
  }

  const open = async () => {
    if (fd !== null) return fd
    const result = await call('uhid_open')
    if (result instanceof Error) return result
    const value = Number(result)
    if (!Number.isInteger(value) || value < 0) return fail('invalid uhid fd')
    fd = value
    return fd
  }

  const create = async (descriptor, options = {}) => {
    const bytes = as_bytes(descriptor)
    if (bytes === null || bytes.length === 0) return fail('invalid report descriptor')
    const opened = await open()
    if (opened instanceof Error) return opened
    const result = await call('uhid_create', fd, bytes, {
      name: String(options.name ?? 'Bluetooth HID'),
      vendor: Number(options.vendor ?? 0),
      product: Number(options.product ?? 0),
      bus: Number(options.bus ?? bus),
    })
    return checked(result)
  }

  const send_input = async (report_id, data) => {
    if (fd === null) return fail('device is not created')
    if (!Number.isInteger(report_id) || report_id < 0 || report_id > 255) return fail('invalid report id')
    const bytes = as_bytes(data)
    if (bytes === null) return fail('report data must be bytes')
    const result = await call('uhid_send', fd, DXBT.UHID_KIND_INPUT, report_id, bytes)
    return checked(result)
  }

  const close = async () => {
    if (fd === null) return null
    const current = fd
    fd = null
    return checked(await call('uhid_close', current))
  }

  const destroy = async () => {
    if (fd === null) return null
    const current = fd
    fd = null
    const name = typeof native?.uhid_destroy === 'function' ? 'uhid_destroy' : 'uhid_close'
    return checked(await call(name, current))
  }

  return {
    open,
    create,
    send_input,
    close,
    destroy,
    fd: () => fd,
    is_open: () => fd !== null,
    kind: DXBT.UHID_KIND_INPUT,
  }
}

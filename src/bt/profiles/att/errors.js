export const fail = (message) => new Error(`att: ${message}`)
export const error_from_response = (pdu) => {
  const error = new Error(`att: ${pdu.error_name} (0x${pdu.error.toString(16)}) at handle 0x${pdu.handle.toString(16)}`)
  error.code = pdu.error
  error.att_error = pdu.error
  error.error_name = pdu.error_name
  error.request_op = pdu.request_op
  error.handle = pdu.handle
  return error
}

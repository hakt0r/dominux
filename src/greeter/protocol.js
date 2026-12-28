export const login_result = ({ user, uid, gid }) => ({ action: 'login', user, uid, gid })
const result_of = (action) => () => ({ action })
export const console_result = result_of('console'),
  reboot_result = result_of('reboot'),
  poweroff_result = result_of('poweroff'),
  unavailable_result = result_of('unavailable')
export const action_result = (
  action,
) => (action === 'reboot' ? reboot_result() : action === 'poweroff' ? poweroff_result() : console_result())
export const protocol_line = (result) => JSON.stringify(result)

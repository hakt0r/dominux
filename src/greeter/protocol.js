// protocol — the one line the display manager reads from stdout. Every action
// is a record with a fixed shape; the DM owns what happens next.

export const login_result = ({ user, uid, gid }) => ({ action: 'login', user, uid, gid })
export const console_result = () => ({ action: 'console' })
export const reboot_result = () => ({ action: 'reboot' })
export const poweroff_result = () => ({ action: 'poweroff' })
export const unavailable_result = () => ({ action: 'unavailable' })

export const action_result = (action) => {
  if (action === 'reboot') return reboot_result()
  if (action === 'poweroff') return poweroff_result()
  return console_result()
}

export const protocol_line = (result) => JSON.stringify(result)

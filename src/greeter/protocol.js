export const login_result = ({ user, uid, gid, session = 'dominux' }) => ({
  action: 'login',
  user,
  uid,
  gid,
  session,
})
const result_of = (action) => () => ({ action })
export const unavailable_result = result_of('unavailable')
export const action_result = (action) => ({ action })
export const protocol_line = (result) => JSON.stringify(result)

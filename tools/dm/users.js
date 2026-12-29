const MIN_HUMAN_UID = 1000
const MAX_HUMAN_UID = 60000
const NO_SHELLS = new Set([
  '', '/', '/bin/false', '/usr/bin/false', '/bin/sync', '/usr/bin/sync',
  '/bin/true', '/usr/bin/true', '/sbin/halt', '/usr/sbin/halt', '/sbin/shutdown', '/usr/sbin/shutdown',
  '/sbin/nologin', '/usr/sbin/nologin', '/bin/nologin', '/usr/bin/nologin',
])
const NO_SHELL_NAMES = new Set(['nologin', 'false', 'sync', 'halt', 'shutdown', 'true'])
const FIELD_COUNT = 7
const fields_of = (line) => line.split(':')
const has_fields = (fields) => fields.length >= FIELD_COUNT
const user_of = (fields) => ({
  name: fields[0],
  uid: Number(fields[2]),
  gid: Number(fields[3]),
  home: fields[5],
  shell: fields[6],
})
export const parse_passwd = (text) =>
  String(text ?? '')
    .split('\n')
    .map(fields_of)
    .filter(has_fields)
    .map(user_of)
export const find_user = (text, name) => parse_passwd(text).find((user) => user.name === name) ?? null
const shell_name = (shell) => String(shell ?? '').split('/').pop()
const is_human = (user) =>
  Number.isInteger(user.uid) && user.uid >= MIN_HUMAN_UID && user.uid < MAX_HUMAN_UID
const has_shell = (user) => !NO_SHELLS.has(user.shell) && !NO_SHELL_NAMES.has(shell_name(user.shell))
export const human_users = (text) => parse_passwd(text).filter(is_human).filter(has_shell)

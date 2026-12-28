const NO_SHELLS = new Set(['', '/usr/sbin/nologin', '/sbin/nologin', '/bin/false', '/usr/bin/false', '/'])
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
const is_human = (user) => Number.isInteger(user.uid) && user.uid > 0 && user.uid < 60000
const has_shell = (user) => !NO_SHELLS.has(user.shell)
export const human_users = (text) => parse_passwd(text).filter(is_human).filter(has_shell)

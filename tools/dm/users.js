// users — the human accounts a display manager may offer. Pure parsing, one
// read of /etc/passwd.

const NO_SHELLS = new Set(['', '/usr/sbin/nologin', '/sbin/nologin', '/bin/false', '/usr/bin/false', '/'])
const FIELD_COUNT = 7

export const parse_passwd = (text) =>
  String(text ?? '')
    .split('\n')
    .map((line) => line.split(':'))
    .filter((fields) => fields.length >= FIELD_COUNT)
    .map((fields) => ({
      name: fields[0],
      uid: Number(fields[2]),
      gid: Number(fields[3]),
      home: fields[5],
      shell: fields[6],
    }))

export const find_user = (text, name) =>
  parse_passwd(text).find((user) => user.name === name) ?? null

export const human_users = (text) =>
  parse_passwd(text)
    .filter((user) => Number.isInteger(user.uid) && user.uid > 0 && user.uid < 60000)
    .filter((user) => !NO_SHELLS.has(user.shell))
    .map(({ name, uid, gid, home, shell }) => ({ name, uid, gid, home, shell }))

// users — the accounts the greeter offers. Human users from /etc/passwd, with
// root as the fallback when the file is missing or has no human accounts.

import { env, readFile } from 'rt:io'
import { find_user, human_users } from '../../tools/dm/users.js'

const FALLBACK_NAME = 'root'
const the_null = () => null

const fallback = (text) => {
  const root = text === null ? null : find_user(text, FALLBACK_NAME)
  return [root ?? { name: FALLBACK_NAME, uid: 0, gid: 0, home: '/root', shell: '/bin/sh' }]
}

export const users_from = (text, current = env('USER') ?? '') => {
  const people = text === null ? [] : human_users(text)
  if (people.length === 0) return fallback(text)
  const first = people.findIndex((user) => user.name === current)
  return first <= 0 ? people : [people[first], ...people.slice(0, first), ...people.slice(first + 1)]
}

export const load_users = async () =>
  users_from(await readFile('/etc/passwd', { encoding: 'utf8' }).catch(the_null))

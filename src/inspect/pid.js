import { readFile, stat } from 'rt:io'
import { the_null } from '../async.js'

const pid_of_stat = (text) => {
  if (text === null) return 0
  const pid = Number(String(text).slice(0, String(text).indexOf(' ')))
  return Number.isInteger(pid) && pid > 0 ? pid : 0
}

export const self_pid = async ({ read = readFile } = {}) => {
  const text = await read('/proc/self/stat', { encoding: 'utf8' }).catch(the_null)
  return pid_of_stat(text)
}

export const pid_alive = async (pid, { inspect = stat } = {}) => {
  const value = Number(pid)
  if (!Number.isInteger(value) || value <= 0) return false
  const info = await inspect(`/proc/${value}`).catch(the_null)
  return info !== null
}

import { readFile } from 'rt:io'
import { SOURCE_SHARE } from './layout.js'
import { the_error } from '../../src/async.js'
export const PAM_PATH = '/etc/pam.d/dominux'
const PAM_SOURCE = `${SOURCE_SHARE}/systemd/pam.d/dominux`
const HEADER = '#%PAM-1.0'
const TYPES = Object.freeze(['auth', 'account', 'password', 'session'])
const INCLUDE = /^@?include\s+([A-Za-z0-9][A-Za-z0-9._-]*)\s*$/
const clean_root = (root) => (typeof root === 'string' && root !== '' && root !== '/' ? root.replace(/\/$/, '') : '')
export const pam_file = (root, name) => `${clean_root(root)}/etc/pam.d/${name}`
const clean_lines = (text) =>
  String(text ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'))
const read_text = async (path, read) => {
  const text = await Promise.resolve().then(() => read(path, { encoding: 'utf8' })).catch(the_error)
  return typeof text === 'string' ? text : null
}
const expand_file = async (name, root, read, seen) => {
  if (seen.has(name)) return []
  seen.add(name)
  const text = await read_text(pam_file(root, name), read)
  return text === null ? [] : expand_text(text, root, read, seen)
}
const expand_text = async (text, root, read, seen) => {
  const lines = []
  for (const line of clean_lines(text)) {
    const match = INCLUDE.exec(line)
    if (match === null) lines.push(line)
    else lines.push(...await expand_file(match[1], root, read, seen))
  }
  return lines
}
const type_of = (line) => line.split(/\s+/)[0]
const group_by_type = (lines) =>
  Object.fromEntries(TYPES.map((type) => [type, lines.filter((line) => type_of(line) === type)]))
const fallback_text = async (read) => {
  const text = await read_text(PAM_SOURCE, read)
  return text === null ? new Error(`${PAM_SOURCE} is missing`) : text
}
const host_groups = async (root, read) => {
  const groups = {}
  for (const type of TYPES) {
    const name = `common-${type}`
    const text = await read_text(pam_file(root, name), read)
    groups[type] = text === null ? [] : await expand_text(text, root, read, new Set([name]))
  }
  return groups
}
const merge_groups = (fallback, host) =>
  Object.fromEntries(TYPES.map((type) => [type, host[type].length > 0 ? host[type] : fallback[type]]))
const render = (lines) => [HEADER, ...TYPES.flatMap((type) => lines[type])].join('\n') + '\n'
export const read_pam_service = async ({ root = '', read = readFile } = {}) => {
  const source = await fallback_text(read)
  if (source instanceof Error) return source
  const fallback = group_by_type(clean_lines(source))
  const host = await host_groups(root, read)
  return render(merge_groups(fallback, host))
}

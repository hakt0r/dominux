import { env, mkdir } from 'rt:io'
import { run } from './exec.js'
import { data_dir, flag_set, stat_of } from './layout.js'
import { stage_text } from './stage.js'
import { attempt, the_error } from '../../src/async.js'

const OUTPUT = { stdout: { encoding: 'utf8' }, stderr: { encoding: 'utf8' } }
const HINT_FLAGS = Object.freeze([
  ['manager', '--manager'],
  ['bootsplash', '--bootsplash'],
  ['now', '--now'],
  ['force', '--force'],
])
export const quote = (value) =>
  /^[A-Za-z0-9@%+=:,./-]+$/.test(value) ? value : `'${String(value).replace(/'/g, `'\\''`)}'`

export const sys_root = (flags = {}) => flags.root ?? env('DOMINUX_DM_ROOT') ?? ''
export const under = (root, path) => `${root === '/' ? '' : root}${path}`
const is_system_root = (flags = {}) => {
  const root = sys_root(flags)
  return root === '' || root === '/'
}
export const current_uid = async (flags = {}) => {
  const text = await query(flags, ['id', '-u'])
  const uid = text === null ? NaN : Number.parseInt(text, 10)
  return Number.isFinite(uid) ? uid : null
}
export const is_root = async (flags = {}) => (await current_uid(flags)) === 0
export const needs_root = async (flags = {}) =>
  !flags.dryRun && is_system_root(flags) && !(await is_root(flags))
const execute = (flags) => flags.run ?? run
const command = async (flags, argv) => {
  const result = await attempt(() => execute(flags)(argv, OUTPUT))
  return result instanceof Error ? null : result
}
export const query = async (flags, argv) => {
  const result = await command(flags, argv)
  if (result === null || result.success !== true) return null
  const text = String(result.stdout ?? '').trim()
  return text === '' ? null : text
}
const ancestor_info = async (path) => {
  let current = String(path ?? '').replace(/\/+$/, '') || '/'
  for (;;) {
    const info = await stat_of(current)
    if (!(info instanceof Error)) return info
    if (current === '/') return null
    current = current.slice(0, current.lastIndexOf('/')) || '/'
  }
}
const writable_by = (info, uid) => {
  const mode = Number(info.mode ?? 0)
  if ((mode & 0o222) === 0) return false
  if (uid === 0) return true
  if (Number(info.uid) === uid && (mode & 0o200) !== 0) return true
  return (mode & 0o002) !== 0
}
export const paths_writable = async (flags, paths, given_uid) => {
  const uid = given_uid === undefined ? await current_uid(flags) : given_uid
  if (uid === null || uid === undefined) return false
  for (const path of paths) {
    const info = await ancestor_info(path)
    if (info === null || !writable_by(info, uid)) return false
  }
  return true
}
const privileged = async (flags, argv) =>
  is_system_root(flags) && !(await is_root(flags)) ? ['sudo', ...argv] : argv
export const call = async (flags, argv) => {
  const final = await privileged(flags, argv)
  if (flags.dryRun) {
    console.log(`would: ${final.join(' ')}`)
    return true
  }
  const result = await command(flags, final)
  if (result !== null && result.success === true) return true
  const detail = result === null ? '' : String(result.stderr ?? '').trim()
  console.error(`dominux: ${final.join(' ')} failed${detail === '' ? '' : `: ${detail}`}`)
  return false
}
const rerun_hint = (flags = {}) => {
  const prefix = data_dir(flags)
  const extras = HINT_FLAGS.filter(([name]) => flag_set(flags, name)).map(([, flag]) => flag)
  const argv = ['sudo', `${prefix}/current/bin/dominux`, 'install', '--prefix', prefix, '--no-service', ...extras]
  return argv.map(quote).join(' ')
}
export const warn_root = (flags, what) => {
  console.warn(`dominux: ${what} needs root; nothing was changed`)
  console.log(`dominux: rerun: ${rerun_hint(flags)}`)
}
export const write_system_file = async (flags, path, text, dry_text, done_text = dry_text) => {
  console.log(flags.dryRun ? `would: ${dry_text}` : `dominux: ${done_text}`)
  if (flags.dryRun) return true
  await mkdir(path.slice(0, path.lastIndexOf('/'))).catch(the_error)
  const written = await stage_text(path, text)
  if (!(written instanceof Error)) return true
  console.error(`dominux: could not write ${path}: ${written.message}`)
  return false
}

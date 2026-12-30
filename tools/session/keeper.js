import { env, readFile } from 'rt:io'
import { Command } from 'rt:process'
import { onSignal, SIG } from 'rt:os'
import { effect } from 'rt:signals'
import { attempt, the_error, the_null } from '../../src/async.js'
import { find_user } from '../dm/users.js'
import { close_session, open_session, pam_env } from './pam.js'
export const CHILD_FLAG = 'session-child'
const CHILD_NAME = CHILD_FLAG.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())
const FAILED = 1
export const child_requested = (flags) => flags?.[CHILD_NAME] === true
const status_code = (status) =>
  status instanceof Error || !Number.isInteger(status?.code) ? FAILED : status.code
const own_argv = async () => {
  const raw = await readFile('/proc/self/cmdline').catch(the_null)
  return raw === null ? [] : new TextDecoder().decode(raw).split('\0').filter((part) => part !== '')
}
const current_uid = async () => {
  const status = await readFile('/proc/self/status', { encoding: 'utf8' }).catch(the_null)
  const match = status === null ? null : /^Uid:\s*(\d+)/m.exec(status)
  return match === null ? null : Number(match[1])
}
const account_of = async (name) => {
  const text = await readFile('/etc/passwd', { encoding: 'utf8' }).catch(the_null)
  const found = text === null ? null : find_user(text, name)
  return found === null ? null : { name: found.name, uid: found.uid, gid: found.gid }
}
const valid_account = (account) =>
  account !== null && Number.isInteger(account.uid) && Number.isInteger(account.gid)
const keeper_plan = async (options) => {
  const uid = await (options.current_uid ?? current_uid)()
  if (uid !== 0) return null
  const name = options.user ?? env('DOMINUX_PAM_USER') ?? ''
  if (name === '') return null
  const account = await (options.account ?? account_of)(name)
  if (!valid_account(account)) return new Error(`dominux: unknown account ${name}`)
  return account.uid === 0 ? null : account
}
const spawn_child = async (account, environment, options) => {
  const argv = await (options.argv ?? own_argv)()
  if (argv.length === 0) return new Error('dominux: cannot read the session command line')
  const spawn = options.spawn ?? ((program, spec) => new Command(program, spec).spawn())
  return attempt(() =>
    spawn(argv[0], {
      args: [...argv.slice(1), `--${CHILD_FLAG}`],
      uid: account.uid,
      gid: account.gid,
      env: environment,
      stdin: 'inherit',
      stdout: 'inherit',
      stderr: 'inherit',
    })
  )
}
const forward = (child) => {
  const interrupt = onSignal(SIG.SIGINT)
  const terminate = onSignal(SIG.SIGTERM)
  const send = (signal) => attempt(() => child.kill(signal))
  const stop_effect = effect(() => {
    if (terminate.value > 0) send('SIGTERM')
    if (interrupt.value > 0) send('SIGINT')
  })
  return () => {
    stop_effect()
    interrupt.dispose?.()
    terminate.dispose?.()
  }
}
const run_keeper = async (display, account, options) => {
  const open = options.open ?? open_session
  const close = options.close ?? close_session
  const opened = await open(display, { user: account.name })
  const child = await spawn_child(account, pam_env(opened.env), options)
  if (child instanceof Error) {
    console.error(child.message)
    await close(opened)
    return FAILED
  }
  const stop = (options.watch ?? forward)(child)
  const status = await child.status.catch(the_error)
  stop()
  await close(opened)
  return status_code(status)
}
export const keep_session = async (display, options = {}) => {
  if (options.child === true) return null
  const plan = await keeper_plan(options)
  if (plan === null) return null
  if (plan instanceof Error) {
    console.error(plan.message)
    return FAILED
  }
  return await run_keeper(display, plan, options)
}

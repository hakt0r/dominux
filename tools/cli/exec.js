// exec — thin, named wrappers over rt:process for the CLI.

import { Command } from 'rt:process'

const the_error = (error) => error

export const run = (argv, options = {}) =>
  new Command(argv[0], { args: argv.slice(1), ...options }).output().catch(the_error)

export const run_text = async (argv, options = {}) => {
  const result = await run(argv, { stdout: { encoding: 'utf8' }, ...options })
  if (result instanceof Error || !result.success) return null
  return String(result.stdout)
}

export const run_trimmed = async (argv, options = {}) => {
  const text = await run_text(argv, options)
  return text === null ? null : text.trim()
}

export const run_inherit = (argv, options = {}) =>
  new Command(argv[0], {
    args: argv.slice(1),
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
    ...options,
  }).status().catch(the_error)

export const run_as = (argv, { uid, gid, ...options } = {}) =>
  new Command(argv[0], {
    args: argv.slice(1),
    uid,
    gid,
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
    ...options,
  }).status().catch(the_error)

export const run_shell = (script, options = {}) =>
  run(['/bin/sh', '-c', script], options)

export const has = async (program) => {
  const path = await run_trimmed(['sh', '-c', `command -v ${program}`]).catch(the_error)
  return path !== null && path !== ''
}

export const succeeded = (result) => result !== null && !(result instanceof Error) && result.success === true

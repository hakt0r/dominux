import { run as default_run } from '../cli/exec.js'
export const OUTPUT = { stdout: { encoding: 'utf8' }, stderr: { encoding: 'utf8' } }
export const runner_of = (options) => options.run ?? default_run

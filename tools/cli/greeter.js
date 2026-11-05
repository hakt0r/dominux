// greeter — `dominux greeter --display :N [--auth FILE]`. The display manager
// runs this on the X server it just started; the only stdout is the result line.

import { run_greeter } from '../../src/greeter/main.js'

const value_of = (value) => (typeof value === 'string' && value !== '' ? value : null)

export const run = async (argv = [], flags = {}) => {
  const positional = argv.map(String)
  const display = value_of(flags.display) ?? positional.find((arg) => arg.startsWith(':')) ?? ':0'
  return (await run_greeter({
    display,
    auth_file: value_of(flags.auth),
    scale: value_of(flags.scale),
  })) ?? 0
}

import { run_greeter } from '../../src/greeter/main.js'
const value_of = (value) => (typeof value === 'string' && value !== '' ? value : null)
const display_of = (flags, positional) =>
  value_of(flags.display) ?? positional.find((arg) => arg.startsWith(':')) ?? ':0'
export const run = async (argv = [], flags = {}) => {
  const positional = argv.map(String)
  const display = display_of(flags, positional)
  return (await run_greeter({
    display,
    auth_file: value_of(flags.auth),
    scale: value_of(flags.scale),
    session: value_of(flags.session),
  })) ?? 0
}

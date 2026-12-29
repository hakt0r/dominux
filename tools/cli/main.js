import { args } from 'rt:os'
import { parse } from './args.js'
import { print_version, wants_version } from './version.js'
export const main = async (argv = args().slice(1)) => {
  const { flags, positional } = parse(argv)
  const [verb, ...rest] = positional
  if (verb !== 'help' && wants_version(verb, flags)) return print_version()
  const { dispatch } = await import('./dispatch.js')
  if (verb !== undefined) return dispatch(verb, rest, flags)
  if (flags.help === true) return dispatch('help', [], flags)
  const { is_tty } = await import('./paths.js')
  if (await is_tty()) return dispatch('ui', [], flags)
  return dispatch('ui', [], { ...flags, plain: true })
}

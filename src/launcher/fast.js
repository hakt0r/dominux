import { parse, USAGE } from './cli.js'
import { sample_config } from './config.js'
import { send_command } from './control.js'
import { control_path_of } from './socket.js'
const is_interactive = (flags) =>
  flags.print === null && flags.webkit !== true && flags.daemon !== true && flags.reindex !== true
export const try_fast = async (
  forwarded,
  { send = send_command, control = control_path_of, output = (text) => console.log(text) } = {},
) => {
  const { flags, positional } = parse(forwarded)
  if (flags.help === true) {
    output(USAGE)
    return 0
  }
  if (flags.dumpConfig === true) {
    output(sample_config().trimEnd())
    return 0
  }
  if (positional.length > 0 && positional[0] !== 'toggle') return null
  if ((flags.json || flags.html) && flags.print === null) flags.print = ''
  if (!is_interactive(flags)) return null
  const verb = flags.settings === true ? 'settings' : 'toggle'
  return (await send(control(flags), verb)) ? 0 : null
}

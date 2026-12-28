import { CONFIG_DIR } from './paths.js'
import { flag_set } from './layout.js'
import { list_profiles } from '../session/profile.js'
import { load_config } from '../session/config.js'
import { attach_requested } from '../session/attach.js'
import { seat_env_values, seat_hook } from '../session/seat.js'
import { attach, launch, stop_sessions } from './session/launch.js'
import { server_command } from '../session/server.js'
import { the_error } from '../../src/async.js'
export { server_command }
const list_sessions = async () => {
  const profiles = await list_profiles(CONFIG_DIR)
  const width = Math.max(...profiles.map((profile) => profile.name.length), 8)
  for (const profile of profiles) {
    console.log(`${profile.name.padEnd(width)}  ${profile.label} — ${profile.description}`)
  }
  return 0
}
export const run = async (argv, flags = {}) => {
  if (flag_set(flags, 'sessionList')) return list_sessions()
  if (flags.stop) return stop_sessions(flags)
  const config = await load_config().catch(the_error)
  if (config instanceof Error) {
    console.error(`dominux: ${config.message}`)
    return 1
  }
  if (attach_requested(flags)) {
    if (seat_hook(flags, seat_env_values()).ownServer) {
      console.error('dominux: --own-server cannot be combined with --attach')
      return 2
    }
    return attach(config, flags)
  }
  return launch(config, flags)
}

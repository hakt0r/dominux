const KILL_SIGNAL = 'SIGTERM'

export const PROBE_ARGV = Object.freeze(['systemd-inhibit', '--version'])
export const INHIBIT_ARGV = Object.freeze([
  'systemd-inhibit',
  '--what=sleep:idle',
  '--why=dominux tray',
  '--mode=block',
  'sleep',
  'infinity',
])

const the_error = (error) => error
const unavailable = () => false

export const probe_inhibitor = (runner) =>
  Promise.resolve()
    .then(() => runner(PROBE_ARGV, {}))
    .then((result) => result.ok === true, unavailable)

export const start_inhibitor = (runner) =>
  Promise.resolve()
    .then(() => runner(INHIBIT_ARGV, { spawn: true }))
    .then((child) => child, the_error)

export const stop_inhibitor = (child) =>
  Promise.resolve()
    .then(() => child.kill(KILL_SIGNAL))
    .then(() => null, the_error)

export const write_choice = (write, path, name) =>
  Promise.resolve()
    .then(() => write(path, `${name}\n`))
    .then(() => null, the_error)

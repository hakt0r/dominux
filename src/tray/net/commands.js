import { Command } from 'rt:process'

const TEXT = { encoding: 'utf-8' }
const NMCLI = 'nmcli'
const TERSE = '-t'

export const READ_DEVICES = Object.freeze([
  NMCLI,
  TERSE,
  '-f',
  'DEVICE,TYPE,STATE,CONNECTION',
  'device',
  'status',
])

export const READ_WIFI = Object.freeze([
  NMCLI,
  TERSE,
  '-f',
  'IN-USE,SSID,SIGNAL,SECURITY,FREQ',
  'device',
  'wifi',
  'list',
])

export const RADIO_ON = Object.freeze([NMCLI, 'radio', 'wifi', 'on'])
export const RADIO_OFF = Object.freeze([NMCLI, 'radio', 'wifi', 'off'])
export const RESCAN = Object.freeze([NMCLI, 'device', 'wifi', 'rescan'])

export const address_argv = (device) => [NMCLI, TERSE, '-f', 'IP4.ADDRESS', 'device', 'show', device]
export const connect_argv = (ssid) => [NMCLI, 'device', 'wifi', 'connect', ssid]
export const device_argv = (device, up) => [NMCLI, 'device', up ? 'connect' : 'disconnect', device]
export const disconnect_argv = (device) => [NMCLI, 'device', 'disconnect', device]

const code_of = (result) => result.code ?? (result.success ? 0 : null)

const failure = (error) => ({ code: null, stdout: '', stderr: String(error?.message ?? error ?? '') })

export const system_runner = (argv) =>
  new Command(argv[0], { args: argv.slice(1), stdout: TEXT, stderr: TEXT }).output().then(
    (result) => ({ code: code_of(result), stdout: result.stdout, stderr: result.stderr }),
    failure,
  )

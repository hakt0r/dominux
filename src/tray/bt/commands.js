// commands — the exact bluetoothctl invocations and the runner seam. Every
// argv is an array; nothing here ever hands a shell a string.

import { Command } from 'rt:process'

const BT = 'bluetoothctl'

export const MISSING_CODE = 127
export const SCAN_SECONDS = 10

export const SHOW = Object.freeze([BT, 'show'])
export const DEVICES = Object.freeze([BT, 'devices'])
export const DEVICES_CONNECTED = Object.freeze([BT, 'devices', 'Connected'])

export const info_argv = (address) => [BT, 'info', String(address)]
export const power_argv = (on) => [BT, 'power', on ? 'on' : 'off']
export const connect_argv = (address) => [BT, 'connect', String(address)]
export const disconnect_argv = (address) => [BT, 'disconnect', String(address)]
export const pair_argv = (address) => [BT, 'pair', String(address)]
export const scan_argv = () => [BT, '--timeout', String(SCAN_SECONDS), 'scan', 'on']

const spawn_failure = (error) => ({
  code: MISSING_CODE,
  stdout: '',
  stderr: error instanceof Error ? error.message : String(error),
})

const normalize_result = (result) => ({
  code: Number.isInteger(result?.code) ? result.code : null,
  stdout: String(result?.stdout ?? ''),
  stderr: String(result?.stderr ?? ''),
})

export const safe_run = (runner, argv) =>
  Promise.resolve()
    .then(() => runner(argv))
    .catch(spawn_failure)
    .then(normalize_result)

export const system_runner = async (argv) => {
  const [program, ...args] = argv
  const options = { args, stdout: { encoding: 'utf-8' }, stderr: { encoding: 'utf-8' } }
  const result = await new Command(program, options).output()
  return { code: result.code, stdout: result.stdout, stderr: result.stderr }
}

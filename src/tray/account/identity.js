import { env, readFile } from 'rt:io'

const UTF8 = Object.freeze({ encoding: 'utf8' })
const PID = /^Pid:\s*(\d+)/m
const EMPTY = ''

const the_empty = () => EMPTY
const text_of = (value) => String(value ?? '').trim()
const first_line = (text) => text.split('\n')[0]

const read_raw = (path) => readFile(path, UTF8).catch(the_empty)

export const read_pid = async () => {
  const match = PID.exec(await read_raw('/proc/self/status'))
  return match === null ? null : Number(match[1])
}

export const read_host = async () => {
  const name = first_line(await read_raw('/etc/hostname'))
  return name === EMPTY ? first_line(await read_raw('/proc/sys/kernel/hostname')) : name
}

export const read_user = () => text_of(env('USER')) || text_of(env('LOGNAME'))

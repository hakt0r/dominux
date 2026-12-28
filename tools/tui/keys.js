import { Command } from 'rt:process'
import { the_error } from '../../src/async.js'
const ESC = '\x1b'
const ESC_WAIT = 30
const ARROWS = Object.freeze({ A: 'up', B: 'down', C: 'right', D: 'left' })
const KEY_KINDS = Object.freeze({
  '\r': 'enter',
  '\n': 'enter',
  '\x03': 'interrupt',
  '\t': 'tab',
  '\x7f': 'backspace',
  '\x08': 'backspace',
})
const stty = async (args) => {
  const result = await new Command('stty', { args, stdin: 'inherit', stdout: { encoding: 'utf8' }, stderr: 'null' })
    .output().catch(the_error)
  if (result instanceof Error || !result.success) return null
  return String(result.stdout ?? '').trim()
}
const state = { saved: null, child: null, token: 0, buffer: '', timer: null, queue: [], waiter: null }
const push = (event) => {
  if (state.waiter !== null) {
    const resolve = state.waiter
    state.waiter = null
    resolve(event)
    return
  }
  state.queue.push(event)
}
export const next = () => {
  if (state.queue.length > 0) return Promise.resolve(state.queue.shift())
  return new Promise((resolve) => {
    state.waiter = resolve
  })
}
const key_of = (char) => {
  const kind = KEY_KINDS[char]
  return kind === undefined ? { type: 'char', char } : { type: kind }
}
const leave = () => {
  if (state.timer !== null) {
    clearTimeout(state.timer)
    state.timer = null
  }
}
const arm_escape = () => {
  if (state.timer !== null) return
  state.timer = setTimeout(() => {
    state.timer = null
    if (state.buffer !== ESC) return
    state.buffer = ''
    push({ type: 'escape' })
  }, ESC_WAIT)
}
const arrow_event = (letter) => {
  const name = ARROWS[letter]
  return name === undefined ? null : { type: name }
}
const consume_csi = (buffer) => {
  const match = /^\x1b\[([0-9;]*)([A-Za-z~])/.exec(buffer)
  if (match === null) return buffer.length > 8 ? { consumed: 1, event: { type: 'escape' } } : null
  return { consumed: match[0].length, event: arrow_event(match[2]) }
}
const consume_one = (buffer) => {
  if (buffer.startsWith(`${ESC}[`)) return consume_csi(buffer)
  if (buffer === ESC) return { wait: true }
  if (buffer.startsWith(ESC)) return { consumed: 1, event: { type: 'escape' } }
  const char = String.fromCodePoint(buffer.codePointAt(0))
  return { consumed: char.length, event: key_of(char) }
}
const drain = () => {
  while (state.buffer.length > 0) {
    const step = consume_one(state.buffer)
    if (step === null) return
    if (step.wait === true) return arm_escape()
    state.buffer = state.buffer.slice(step.consumed)
    if (step.event !== null) push(step.event)
  }
}
const feed = (text) => {
  leave()
  state.buffer += text
  drain()
}
const pump = async (child, token) => {
  const decoder = new TextDecoder()
  for await (const chunk of child.stdout) {
    if (token !== state.token) return
    const text = decoder.decode(chunk, { stream: true })
    if (typeof chunk.release === 'function') chunk.release()
    feed(text)
  }
}
const start = () => {
  const token = ++state.token
  const child = new Command('cat', { stdin: 'inherit', stdout: 'piped', stderr: 'null' }).spawn()
  state.child = child
  pump(child, token).catch(the_error)
}
const restore = async () => {
  if (state.saved !== null) await stty([state.saved])
  else await stty(['sane'])
}
export const open = async () => {
  if (state.child !== null) return
  if (state.saved === null) state.saved = await stty(['-g'])
  await stty(['raw', '-echo', '-isig'])
  start()
}
export const pause = async () => {
  state.token += 1
  leave()
  state.buffer = ''
  state.queue = []
  if (state.child !== null) state.child.kill()
  state.child = null
  await restore()
}
export const resume = () => open()
export const close = async () => {
  await pause()
}

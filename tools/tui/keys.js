// keys — raw terminal input via a `cat` child, decoded into key events.

import { Command } from 'rt:process'

const ESC = '\x1b'
const ESC_WAIT = 30
const ARROWS = Object.freeze({ A: 'up', B: 'down', C: 'right', D: 'left' })

const the_error = (error) => error

const stty = async (args) => {
  const result = await new Command('stty', {
    args,
    stdin: 'inherit',
    stdout: { encoding: 'utf8' },
    stderr: 'null',
  }).output().catch(the_error)
  if (result instanceof Error || !result.success) return null
  return String(result.stdout ?? '').trim()
}

const state = {
  saved: null,
  child: null,
  token: 0,
  buffer: '',
  timer: null,
  queue: [],
  waiter: null,
}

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
  if (char === '\r' || char === '\n') return { type: 'enter' }
  if (char === '\x03') return { type: 'interrupt' }
  if (char === '\t') return { type: 'tab' }
  if (char === '\x7f' || char === '\x08') return { type: 'backspace' }
  return { type: 'char', char }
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

const drain = () => {
  while (state.buffer.length > 0) {
    const buffer = state.buffer
    if (buffer.startsWith(`${ESC}[`)) {
      const match = /^\x1b\[([0-9;]*)([A-Za-z~])/.exec(buffer)
      if (match === null) {
        if (buffer.length > 8) {
          state.buffer = buffer.slice(1)
          push({ type: 'escape' })
          continue
        }
        return
      }
      state.buffer = buffer.slice(match[0].length)
      const name = ARROWS[match[2]]
      if (name !== undefined) push({ type: name })
      continue
    }
    if (buffer === ESC) {
      arm_escape()
      return
    }
    if (buffer.startsWith(ESC)) {
      state.buffer = buffer.slice(1)
      push({ type: 'escape' })
      continue
    }
    const char = String.fromCodePoint(buffer.codePointAt(0))
    state.buffer = buffer.slice(char.length)
    push(key_of(char))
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

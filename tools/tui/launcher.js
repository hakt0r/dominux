import { is_tty } from '../cli/paths.js'
import { the_error, the_null } from '../../src/async.js'
import * as keys from './keys.js'
import { DELTA } from './launcher-config.js'
import { go, items_of, selected, state } from './launcher-state.js'
import { enter_screen, render, restore_screen } from './launcher-view.js'
import { activate, plain, probe } from './launcher-actions.js'
const move = async (delta) => {
  const count = items_of().length
  state.cursor = (state.cursor + delta + count) % count
  await render()
}
const select = async () => {
  const item = selected()
  if (item === undefined) return false
  if (await activate(item) === 'quit') return true
  await render()
  return false
}
const jump = async (index) => {
  if (index >= items_of().length) return
  state.cursor = index
  await select()
}
const leave = async () => {
  if (state.view === 'home') return true
  go('home')
  await render()
  return false
}
const toggle_help = async (value) => {
  state.help = value
  await render()
  return false
}
const handle_char = async (char) => {
  if (char === 'q') return true
  if (char === '?') return await toggle_help(true)
  if (char >= '1' && char <= '9') {
    await jump(Number(char) - 1)
    return false
  }
  return false
}
const handle = async (key) => {
  if (key.type === 'interrupt') return true
  if (state.help === true) return await toggle_help(false)
  if (key.type === 'escape') return await leave()
  if (key.type === 'enter') return await select()
  const delta = key.type === 'char' ? DELTA[key.char] : DELTA[key.type]
  if (delta !== undefined) {
    await move(delta)
    return false
  }
  if (key.type !== 'char') return false
  return await handle_char(key.char)
}
const loop = async () => {
  while (true) {
    if (await handle(await keys.next()) === true) return 0
  }
}
const interactive = async (flags) => {
  state.flags = flags
  const opened = await keys.open().then(the_null, the_error)
  if (opened instanceof Error) return plain()
  enter_screen()
  let code = 0
  try {
    await render()
    probe()
    code = await loop()
  } finally {
    restore_screen()
    await keys.close()
  }
  return code
}
export const run = async (_argv, flags) => {
  state.flags = flags ?? {}
  if (state.flags.plain === true || !(await is_tty())) return plain()
  return interactive(state.flags)
}

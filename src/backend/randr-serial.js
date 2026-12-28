import { noop, the_error } from '../async.js'
export const randr_serial = async (state, task) => {
  const previous = state.randrSerial ?? Promise.resolve()
  let release = noop
  const current = new Promise((resolve) => {
    release = resolve
  })
  state.randrSerial = current
  await previous.catch(the_error)
  try {
    return await task()
  } finally {
    release()
    if (state.randrSerial === current) state.randrSerial = null
  }
}

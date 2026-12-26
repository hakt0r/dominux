// randr-serial — one at a time for RandR configure and hotplug rescan. A
// configure must never overlap a rescan's allocation/commit sequence.

const noop = () => {}
const the_error = (error) => error

export const randr_serial = async (state, task) => {
  const previous = state.randrSerial ?? Promise.resolve()
  let release = noop
  const current = new Promise((resolve) => { release = resolve })
  state.randrSerial = current
  await previous.catch(the_error)
  try {
    return await task()
  } finally {
    release()
    if (state.randrSerial === current) state.randrSerial = null
  }
}

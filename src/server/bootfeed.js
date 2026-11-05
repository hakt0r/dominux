// bootfeed — connects the boot model to the journal, kernel ring or console.
// One start, one tick, one stop; the journals live behind journal.js.

import { create_journal } from '../backend/journal.js'

const the_error = (error) => error
const noop = () => {}

export const create_bootfeed = ({
  boot = null,
  log = noop,
  now = () => Date.now(),
  journal = create_journal,
} = {}) => {
  const feed = journal({
    push: (line) => boot?.push?.(line),
    units: () => boot?.units_snapshot?.() ?? [],
    log,
    now,
  })
  let started = null

  const start = () => {
    if (started === null) started = feed.start().catch(the_error)
    return started
  }

  const tick = (t = now()) => feed.tick(t)

  const stop = () => feed.stop()

  return {
    start,
    tick,
    stop,
    get source() {
      return feed.source
    },
  }
}

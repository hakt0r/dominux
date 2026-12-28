import { create_journal } from '../backend/journal.js'
const the_error = (error) => error, noop = () => {}
export const create_bootfeed = ({ boot = null, log = noop, now = () => Date.now(), journal = create_journal } = {}) => {
  const feed = journal({ push: (line) => boot?.push?.(line), units: () => boot?.units_snapshot?.() ?? [], log, now,})
  let started = null
  const start = () => started ?? (started = feed.start().catch(the_error))
  return { start, tick: (t = now()) => feed.tick(t), stop: () => feed.stop() }}

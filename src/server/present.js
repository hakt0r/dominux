// present — the queue of pending PresentPixmap requests.

export const queue_present = (state, record) => {
  const queue = state.presents ?? (state.presents = [])
  queue.push(record)
  return record
}

export const take_present = (state) => {
  const queue = state.presents ?? (state.presents = [])
  return queue.length === 0 ? null : queue.shift()
}

export const complete_present = (state, record) => {
  if (record === null) return null
  record.complete = true
  record.ust = record.ust ?? state.time * 1000
  return record
}

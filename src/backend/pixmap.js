// pixmap — cooperative pins that keep a client dma-buf's fd and GPU image
// alive while an asynchronous import, export or readback still uses them.

export const pin = (record) => {
  if (record === null || record === undefined) return null
  record.pins = (record.pins ?? 0) + 1
  return null
}

export const unpin = (record) => {
  if (record === null || record === undefined || !(record.pins > 0)) return null
  record.pins -= 1
  if (record.pins > 0) return null
  const finish = record.releaseWhenFree
  if (typeof finish !== 'function') return null
  record.releaseWhenFree = null
  finish()
  return null
}

export const with_pin = (record, task) => {
  pin(record)
  return Promise.resolve().then(task).then(
    (value) => {
      unpin(record)
      return value
    },
    (error) => {
      unpin(record)
      throw error
    },
  )
}

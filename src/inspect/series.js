const number_of = (value) => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

const quantile = (sorted, fraction) => {
  if (sorted.length === 0) return 0
  const index = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * fraction)))
  return sorted[index]
}

export const create_series = (capacity = 120) => {
  const size = Math.max(1, Math.trunc(Number(capacity) || 1))
  const values = new Float64Array(size)
  let head = 0
  let count = 0

  const list = () => {
    const out = new Array(count)
    for (let index = 0; index < count; index++) {
      out[index] = values[(head - count + index + size) % size]
    }
    return out
  }

  const stats = () => {
    if (count === 0) return { avg: 0, min: 0, max: 0, last: 0, p50: 0, p95: 0, count: 0 }
    const ordered = list().sort((left, right) => left - right)
    const sum = ordered.reduce((total, value) => total + value, 0)
    return {
      avg: sum / ordered.length,
      min: ordered[0],
      max: ordered[ordered.length - 1],
      last: values[(head - 1 + size) % size],
      p50: quantile(ordered, 0.5),
      p95: quantile(ordered, 0.95),
      count: ordered.length,
    }
  }

  return {
    capacity: size,
    get length() {
      return count
    },
    push(value) {
      values[head] = number_of(value)
      head = (head + 1) % size
      count = Math.min(count + 1, size)
    },
    list,
    stats,
  }
}

// levels — the audio monitor ring. Four rows (sink L/R, source L/R) of short
// history, fed from the audio provider's latest `levels` snapshot each update.

export const LEVEL_ROWS = 4
export const LEVEL_COLUMNS = 64

const channel_of = (pair, index) => (pair === null || pair === undefined ? 0 : pair[index] ?? 0)

export const create_levels = ({ rows = LEVEL_ROWS, columns = LEVEL_COLUMNS } = {}) => {
  const data = new Float32Array(rows * columns)
  let head = 0

  return {
    rows,
    columns,
    data,
    get head() {
      return head
    },
    push(levels) {
      head = (head + 1) % columns
      const sink = levels?.sink ?? null
      const source = levels?.source ?? null
      data[head] = channel_of(sink, 0)
      data[columns + head] = channel_of(sink, 1)
      data[columns * 2 + head] = channel_of(source, 0)
      data[columns * 3 + head] = channel_of(source, 1)
    },
    value(row, column) {
      return data[row * columns + column] ?? 0
    },
  }
}

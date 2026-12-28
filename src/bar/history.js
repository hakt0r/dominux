export const HISTORY_ROWS = 32
const HISTORY_COLUMNS = 256
export const create_history = ({ rows = HISTORY_ROWS, columns = HISTORY_COLUMNS } = {}) => {
  const data = new Float32Array(rows * columns)
  let head = 0, active = 0
  return {
    rows,
    columns,
    data,
    get head() {
      return head
    },
    get active() {
      return active
    },
    push(series) {
      head = (head + 1) % columns
      active = Math.min(rows, Array.isArray(series) ? series.length : 0)
      for (let row = 0; row < rows; row++) data[row * columns + head] = series[row] ?? 0
    },
    value: (row, column) => data[row * columns + column] ?? 0,
  }
}

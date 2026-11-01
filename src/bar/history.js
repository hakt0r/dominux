export const HISTORY_ROWS = 32
export const HISTORY_COLUMNS = 256

export const create_history = ({ rows = HISTORY_ROWS, columns = HISTORY_COLUMNS } = {}) => {
  const data = new Float32Array(rows * columns)
  let head = 0

  return {
    rows,
    columns,
    data,
    get head() {
      return head
    },
    push(series) {
      head = (head + 1) % columns
      for (let row = 0; row < rows; row++) data[row * columns + head] = series[row] ?? 0
    },
    value(row, column) {
      return data[row * columns + column] ?? 0
    },
  }
}

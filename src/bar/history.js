export const HISTORY_ROWS = 32
export const HISTORY_COLUMNS = 256

export const create_history = ({ rows = HISTORY_ROWS, columns = HISTORY_COLUMNS } = {}) => {
  const data = new Float32Array(rows * columns)
  let head = 0
  let active = 0

  return {
    rows,
    columns,
    data,
    get head() {
      return head
    },
    // How many rows the last frame actually filled: the shader spreads these
    // over the strip height, so an idle 1-core box still fills the graph.
    get active() {
      return active
    },
    push(series) {
      head = (head + 1) % columns
      active = Math.min(rows, Array.isArray(series) ? series.length : 0)
      for (let row = 0; row < rows; row++) data[row * columns + head] = series[row] ?? 0
    },
    value(row, column) {
      return data[row * columns + column] ?? 0
    },
  }
}

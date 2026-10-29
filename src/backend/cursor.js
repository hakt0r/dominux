// cursor — built-in 24x24 cursors and the backend upload hooks.

export const CURSOR_WIDTH = 24
export const CURSOR_HEIGHT = 24

const spans = (rows) => {
  const bitmap = new Uint32Array(CURSOR_HEIGHT)
  rows.forEach((row, y) => {
    for (const [start, end] of row) {
      for (let x = start; x <= end && x < CURSOR_WIDTH; x++) bitmap[y] |= 1 << x
    }
  })
  return bitmap
}

const arrow_rows = () => {
  const rows = []
  for (let y = 0; y < 16; y++) rows.push([[0, Math.min(y, 8)]])
  for (let y = 16; y < CURSOR_HEIGHT; y++) rows.push([[4, 7]])
  return rows
}

const text_rows = () => {
  const rows = []
  for (let y = 0; y < 3; y++) rows.push([[9, 14]])
  for (let y = 3; y < 21; y++) rows.push([[11, 12]])
  for (let y = 21; y < CURSOR_HEIGHT; y++) rows.push([[9, 14]])
  return rows
}

const wait_rows = () => {
  const rows = []
  for (let y = 0; y < CURSOR_HEIGHT; y++) {
    const depth = y < 12 ? y : 23 - y
    const grow = Math.floor((depth * 5) / 11)
    rows.push([[4 + grow, 19 - grow]])
  }
  return rows
}

const arrow = spans(arrow_rows())

const BITMAPS = Object.freeze({
  default: { bitmap: arrow, hotspotX: 0, hotspotY: 0 },
  left_ptr: { bitmap: arrow, hotspotX: 0, hotspotY: 0 },
  text: { bitmap: spans(text_rows()), hotspotX: 11, hotspotY: 12 },
  wait: { bitmap: spans(wait_rows()), hotspotX: 11, hotspotY: 11 },
})

export const cursor_names = () => Object.keys(BITMAPS)

const upload = (state) => {
  if (state.backend !== null && typeof state.backend?.set_cursor === 'function') state.backend.set_cursor(state.cursor)
}

export const set_cursor = (state, name = 'default') => {
  const shape = BITMAPS[name] ?? BITMAPS.default
  state.cursor = {
    name: BITMAPS[name] === undefined ? 'default' : name,
    width: CURSOR_WIDTH,
    height: CURSOR_HEIGHT,
    hotspotX: shape.hotspotX,
    hotspotY: shape.hotspotY,
    bitmap: shape.bitmap,
  }
  state.cursorVisible = true
  upload(state)
  return state.cursor
}

export const hide_cursor = (state) => {
  state.cursorVisible = false
  if (typeof state.backend?.hide_cursor === 'function') state.backend.hide_cursor()
}

export const show_cursor = (state) => {
  state.cursorVisible = true
  if (state.cursor === undefined || state.cursor === null) set_cursor(state, 'default')
  else upload(state)
  return state.cursor
}

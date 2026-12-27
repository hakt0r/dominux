// hover — pointer dwell prewarm for the tray menus. A deliberate hover starts
// the hidden WebKit render long before the click, while a flyover stays cheap.

const HOVER_WARM_MS = 80

export const create_hover_warm = ({
  delay = HOVER_WARM_MS,
  hit,
  busy = () => false,
  warm,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) => {
  let hovered = null
  let timer = 0

  const cancel = () => {
    if (timer === 0) return
    clearTimer(timer)
    timer = 0
  }

  const leave = () => {
    hovered = null
    cancel()
  }

  const move = (x, y) => {
    const id = hit(x, y)
    if (id === hovered) return
    hovered = id
    cancel()
    if (id === null || busy()) return
    timer = setTimer(() => {
      timer = 0
      if (!busy()) warm(id)
    }, delay)
  }

  return { move, leave }
}

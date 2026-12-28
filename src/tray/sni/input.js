export const WHEEL_UP = 4
export const WHEEL_DOWN = 5
export const WHEEL_LEFT = 6
export const WHEEL_RIGHT = 7
export const LEFT_BUTTON = 1
export const MIDDLE_BUTTON = 2
export const RIGHT_BUTTON = 3

export const button_action = ({ button = LEFT_BUTTON, item_is_menu = false, menu_available = true } = {}) => {
  const pressed = Number(button)
  if (pressed === LEFT_BUTTON) {
    if (item_is_menu === true) return menu_available ? { kind: 'menu' } : { kind: 'context' }
    return { kind: 'activate' }
  }
  if (pressed === MIDDLE_BUTTON) return { kind: 'secondary' }
  if (pressed === RIGHT_BUTTON) return menu_available ? { kind: 'menu' } : { kind: 'context' }
  if (pressed === WHEEL_UP) return { kind: 'scroll', delta: 1, orientation: 'vertical' }
  if (pressed === WHEEL_DOWN) return { kind: 'scroll', delta: -1, orientation: 'vertical' }
  if (pressed === WHEEL_LEFT) return { kind: 'scroll', delta: -1, orientation: 'horizontal' }
  if (pressed === WHEEL_RIGHT) return { kind: 'scroll', delta: 1, orientation: 'horizontal' }
  return null
}

export const root_point = ({ surface_x = 0, surface_y = 0, x = 0, y = 0 } = {}) => Object.freeze({
  root_x: Math.round(Number(surface_x) + Number(x)),
  root_y: Math.round(Number(surface_y) + Number(y)),
})

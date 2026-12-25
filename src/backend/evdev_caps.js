// evdev_caps — device classification from the EVIOCGBIT/EVIOCGPROP bitmaps
// plus the companion-node dedupe. Pure functions over byte arrays.

const REL_X = 0
const REL_Y = 1
const REL_HWHEEL = 6
const REL_WHEEL = 8
const REL_WHEEL_HI_RES = 11
const REL_HWHEEL_HI_RES = 12

const INPUT_PROP_POINTER = 0x00
const INPUT_PROP_DIRECT = 0x01
const INPUT_PROP_BUTTONPAD = 0x02

export const BTN_LEFT = 0x110
export const BTN_TOOL_PEN = 0x140
export const BTN_TOOL_RUBBER = 0x141
export const BTN_TOUCH = 0x14a

export const BUTTONS = new Map([
  [0x110, 1], [0x111, 3], [0x112, 2], [0x113, 8], [0x114, 9], [0x115, 9], [0x116, 8],
])

export const EMPTY_CAPS = Object.freeze({
  keyboard: false, pointer: false, touch: false, left: false, relative: false, pen: false,
  wheel: false, hwheel: false, wheelHiRes: false, hwheelHiRes: false,
})

export const has_bit = (bytes, bit) => (bytes[bit >> 3] & (1 << (bit & 7))) !== 0

const rel_flag = (rel_bytes, ...codes) =>
  rel_bytes !== null && codes.some((code) => has_bit(rel_bytes, code))

const button_number = (key_bytes) => {
  let highest = 0
  for (const [code, number] of BUTTONS) if (has_bit(key_bytes, code)) highest = Math.max(highest, number)
  return highest
}

export const capabilities = (key_bytes, rel_bytes) => {
  const relative = rel_bytes !== null && (has_bit(rel_bytes, REL_X) || has_bit(rel_bytes, REL_Y))
  const wheel = rel_flag(rel_bytes, REL_WHEEL, REL_WHEEL_HI_RES)
  const hwheel = rel_flag(rel_bytes, REL_HWHEEL, REL_HWHEEL_HI_RES)
  const wheelHiRes = rel_flag(rel_bytes, REL_WHEEL_HI_RES)
  const hwheelHiRes = rel_flag(rel_bytes, REL_HWHEEL_HI_RES)
  if (key_bytes === null) return { ...EMPTY_CAPS, relative, wheel, hwheel, wheelHiRes, hwheelHiRes }
  const keyboard = [1, 2, 14, 28, 57, 0x71].some((code) => has_bit(key_bytes, code))
  const buttons = [...BUTTONS.keys()].filter((code) => has_bit(key_bytes, code)).length
  const touch = has_bit(key_bytes, BTN_TOUCH)
  const pen = has_bit(key_bytes, BTN_TOOL_PEN) || has_bit(key_bytes, BTN_TOOL_RUBBER)
  const buttonCount = Math.max(button_number(key_bytes), touch ? 3 : 1, wheel ? 5 : 0, hwheel ? 7 : 0)
  return {
    keyboard, pointer: buttons > 0 || touch || pen, touch, left: has_bit(key_bytes, BTN_LEFT), relative, pen,
    wheel, hwheel, wheelHiRes, hwheelHiRes, buttonCount,
  }
}

export const is_direct = (props, abs, caps) =>
  (props !== null && has_bit(props, INPUT_PROP_DIRECT)) ||
  (props !== null && !has_bit(props, INPUT_PROP_POINTER) && caps.touch && !caps.left && !caps.relative) ||
  (props === null && caps.touch && !caps.left && !caps.relative && abs.x !== null)

export const device_flags = (props, abs, caps) => ({
  direct: is_direct(props, abs, caps),
  buttonpad: props !== null && has_bit(props, INPUT_PROP_BUTTONPAD),
})

const is_pointer_companion = (device, other) =>
  other !== device &&
  device.phys !== '' && other.phys === device.phys &&
  other.caps.relative !== true &&
  (other.buttonpad === true || other.abs.mt === true)

export const is_companion_mouse = (device, devices) =>
  device.caps.relative === true && device.abs.mt !== true && device.buttonpad !== true &&
  devices.some((other) => is_pointer_companion(device, other))

export const without_companion_mice = (devices) =>
  devices.filter((device) => !is_companion_mouse(device, devices))

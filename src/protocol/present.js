// PRESENT 1.4 minor opcodes, event kinds, options and completion modes.

export const PRESENT = Object.freeze({
  QueryVersion: 0,
  Pixmap: 1,
  NotifyMSC: 2,
  SelectInput: 3,
  QueryCapabilities: 4,
  PixmapSynced: 5,
})

export const PRESENT_EVENT = Object.freeze({
  ConfigureNotify: 0,
  CompleteNotify: 1,
  IdleNotify: 2,
  RedirectNotify: 3,
})

export const PRESENT_EVENT_MASK = Object.freeze({
  ConfigureNotify: 1 << 0,
  CompleteNotify: 1 << 1,
  IdleNotify: 1 << 2,
  RedirectNotify: 1 << 3,
})

export const PRESENT_OPTION = Object.freeze({
  None: 0,
  Async: 1 << 0,
  Copy: 1 << 1,
  UST: 1 << 2,
  Suboptimal: 1 << 3,
  AsyncMayTear: 1 << 4,
})

export const PRESENT_CAPABILITY = Object.freeze({
  None: 0,
  Async: 1,
  Fence: 2,
  UST: 4,
  AsyncMayTear: 8,
  Syncobj: 16,
})

export const PRESENT_COMPLETE_KIND = Object.freeze({
  Pixmap: 0,
  NotifyMSC: 1,
})

export const PRESENT_COMPLETE_MODE = Object.freeze({
  Copy: 0,
  Flip: 1,
  Skip: 2,
  SuboptimalCopy: 3,
})

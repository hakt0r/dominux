// head-mode — the transition between the single-head presentation path and
// the multi-head virtual-root composition path.

import { active_heads } from './head-model.js'
import { bind_single_root } from './head-layout.js'
import { leave_direct } from './direct.js'
import { drop_hardware_cursor, install_hardware_cursor, wrap_cursor_visibility } from './cursor.js'
import { present_cpu, present_prime } from './kms-present.js'

export const activate_multihead = async (state) => {
  const backend = state.backend
  if (backend === null || backend === undefined || backend.multihead === true) return null
  backend.multihead = true
  const renderer = backend.renderer
  for (const head of active_heads(backend)) {
    if (head.ownsScanoutImage === true && head.scanoutImage !== null && head.scanoutImage !== undefined &&
        !(head.cpuScanout === true && head.cpuImage === head.scanoutImage)) {
      renderer?.free_image?.(head.scanoutImage)
      head.scanoutImage = null
    }
    head.ownsScanoutImage = false
  }
  if (backend.direct !== null && backend.direct !== undefined) await leave_direct(state)
  backend.direct = null
  backend.directQueue = []
  backend.directPending = false
  backend.needFullCompose = true
  await drop_hardware_cursor(state)
  return null
}

const restore_single = (state, head) => {
  const backend = state.backend
  if (head === null) {
    backend.presentScanout = () => null
    return null
  }
  const width = Math.max(1, head.width ?? state.screen.width)
  const height = Math.max(1, head.height ?? state.screen.height)
  bind_single_root(state, head, width, height)
  backend.presentScanout = head.cpuScanout === true ? present_cpu : present_prime
  if (backend.hardwareCursor === true && head.cursorPlaneId > 0) {
    install_hardware_cursor(state, { id: head.cursorPlaneId }, head.cursorCaps ?? {})
    wrap_cursor_visibility(state)
  }
  return null
}

export const deactivate_multihead = async (state) => {
  const backend = state.backend
  if (backend === null || backend === undefined || backend.multihead !== true) return null
  const heads = active_heads(backend)
  if (heads.length !== 1) return null
  backend.multihead = false
  backend.needFullCompose = true
  return restore_single(state, heads[0])
}

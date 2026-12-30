import { MENU_CHROME } from '../tray/kit.js'
import { noop, the_error } from '../async.js'
import {
  centre_document,
  centre_height,
  CENTRE_WIDTH,
  toast_document,
  toast_height,
  toast_position,
  toast_width,
} from './kit.js'
import { menu_of } from './menu.js'
const TOP_INDEX = 0
const MAX_MENU_FRACTION = 0.75
const popup_for = async (state, open_popup) => {
  if (state.popup === false) return null
  if (state.popup !== undefined) return state.popup
  const factory = typeof open_popup === 'function' ? open_popup : () => open_popup
  const created = await Promise.resolve().then(factory).catch(the_error)
  if (created === null || created === undefined || created instanceof Error) {
    state.popup = false
    return null
  }
  state.popup = created
  return created
}
export const create_view = ({ state, centre, theme, open_popup, get_display, token_of, busy_now, top_inset = 0 }) => {
  const box_at = (at, width, height) => {
    const { origin, ratio } = get_display()
    return {
      x: origin.x + Math.round(at.x * ratio),
      y: origin.y + Math.round(at.y * ratio),
      width: Math.round(width * ratio),
      height: Math.round(height * ratio),
    }
  }
  const toast_box = (top) => {
    const display = get_display()
    const width = toast_width(top)
    const box = box_at(
      toast_position(display.logical, width, TOP_INDEX),
      width,
      toast_height(top),
    )
    return { ...box, y: box.y + Math.round(Number(top_inset) || 0) }
  }
  const centre_box = (menu) => {
    const display = get_display()
    const at = toast_position(display.logical, CENTRE_WIDTH, TOP_INDEX)
    const width = CENTRE_WIDTH + 2 * MENU_CHROME.gutter_x
    const height = Math.min(centre_height(menu), Math.round(display.logical.height * MAX_MENU_FRACTION))
    const x = display.origin.x + Math.round((at.x - MENU_CHROME.gutter_x) * display.ratio)
    const y = display.origin.y + Math.round((at.y - MENU_CHROME.gutter_top) * display.ratio) +
      Math.round(Number(top_inset) || 0)
    const box_width = Math.round(width * display.ratio), box_height = Math.round(height * display.ratio)
    const right = display.origin.x + Math.round(display.raw.width)
    return { x: Math.max(display.origin.x, Math.min(x, right - box_width)), y, width: box_width, height: box_height }
  }
  const render_key = (top) => state.centre_open ? `centre:${centre.revision()}` : `toast:${top.id}:${token_of(top)}`
  const forget_handle = () => {
    state.handle = null
    state.top_id = null
    state.rendered_key = null
  }
  const close_handle = async () => {
    const handle = state.handle
    forget_handle()
    if (handle !== null) await handle.close().catch(the_error)
  }
  const usable = () => state.handle !== null && state.handle.closed !== true
  const prefetch = async (popup, document, box) => {
    if (typeof popup.prefetch === 'function') {
      await Promise.resolve().then(() => popup.prefetch(document, box.width, box.height)).catch(noop)
    }
  }
  const place = async (popup, id, document, box) => {
    if (usable()) {
      const moved = await state.handle.move(box).catch(the_error)
      const updated = await state.handle.update(document).catch(the_error)
      if (updated !== false && moved !== false && !(updated instanceof Error) && !(moved instanceof Error)) {
        state.top_id = id
        return true
      }
    }
    await close_handle()
    await prefetch(popup, document, box)
    const handle = await popup.open({ document, ...box }).catch(the_error)
    if (handle === null || handle === undefined || handle instanceof Error) return false
    state.handle = handle
    state.top_id = id
    return true
  }
  const scene_of = (top) => {
    if (state.centre_open) {
      const menu = menu_of(centre.read())
      return { id: null, document: centre_document(menu, theme), box: centre_box(menu) }
    }
    return { id: top.id, document: toast_document(top, theme), box: toast_box(top) }
  }
  const render = async () => {
    if (!state.centre_open && busy_now()) {
      forget_handle()
      return null
    }
    const top = centre.active()
    if (!state.centre_open && top === null) {
      if (state.handle !== null) await close_handle()
      return null
    }
    const key = render_key(top)
    if (key === state.rendered_key) return null
    const popup = await popup_for(state, open_popup)
    if (popup === null) return null
    const scene = scene_of(top)
    if (await place(popup, scene.id, scene.document, scene.box)) state.rendered_key = key
    return null
  }
  return Object.freeze({ render, forget_handle, close_handle })
}

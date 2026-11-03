import { create_presenter as create_shared_presenter, present_options } from '../x11p/presenter.js'

export const BAR_RING = 4
export const BAR_PRESENT_OPTIONS = present_options(false)

export const create_presenter = (options) =>
  create_shared_presenter({ ...options, ring: BAR_RING, copy: false })

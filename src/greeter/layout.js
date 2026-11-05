// layout — the sign-in card's geometry. One function serves the live client and
// the preview renderer, so a frame that fits at 1x also fits at 2x.

import { current_user, MENU_ITEMS, masked_of } from './model.js'

export const WORDMARK = Object.freeze({ title: 'dominux', tagline: 'X11  \u00b7  DRM  \u00b7  VULKAN' })

const BASE = Object.freeze({
  mark: 40,
  title: 54,
  min_title: 24,
  tagline: 12,
  kicker: 11,
  label: 11,
  value: 22,
  status: 12,
  hint: 11,
  button: 13,
  card: 640,
  pad: 30,
})

const GLYPH_RATIO = 0.62
const MAX_DOTS = 64
const HINT_ROOM = 110
const the_min = (value, other) => Math.min(value, other)

const title_size = (ui, width, margin, mark, title) => {
  const room = Math.max(1, width - margin * 2 - mark - ui(18))
  const fit = Math.floor(room / Math.max(1, title.length * GLYPH_RATIO))
  return Math.max(ui(BASE.min_title), the_min(ui(BASE.title), fit))
}

export const greeter_layout = (options = {}) => {
  let scale = Math.max(0.5, Number(options.scale) || 1)
  let layout = layout_at(options, scale)
  for (let attempt = 0; attempt < 16 && overflows(layout); attempt++) {
    const next = Math.max(0.5, scale * 0.93)
    if (next === scale) break
    scale = next
    layout = layout_at(options, scale)
  }
  return layout
}

const overflows = (layout) =>
  layout.card.y + layout.card.height > layout.footer.y - layout.ui(8)

const layout_at = ({ width, height, text = WORDMARK } = {}, scale) => {
  const w = Math.max(1, Math.floor(width))
  const h = Math.max(1, Math.floor(height))
  const s = Math.max(0.5, Number(scale) || 1)
  const ui = (value) => Math.max(1, Math.round(value * s))
  const margin = Math.max(ui(18), Math.round(Math.min(w, h) * 0.045))
  const title = String(text?.title ?? WORDMARK.title)
  const taglineText = String(text?.tagline ?? WORDMARK.tagline)

  const markSize = ui(BASE.mark)
  const mark = {
    x: margin,
    y: margin,
    size: markSize,
    offset: Math.round(markSize * 0.38),
    third: Math.round(markSize * 0.74),
  }
  const titleSize = title_size(ui, w, margin, markSize, title)
  const titleBox = { x: margin + markSize + ui(18), y: margin, size: titleSize, limit: w - margin }
  const taglineSize = ui(BASE.tagline)
  const taglineY = margin + Math.round(titleSize * 1.05)
  const tagline = { x: titleBox.x, y: taglineY, size: taglineSize, limit: w - margin }
  const headerBottom = taglineY + Math.round(taglineSize * 1.6)

  const footerSize = ui(BASE.hint)
  const footer = { x: margin, right: w - margin, y: h - margin - ui(18), size: footerSize }

  const pad = ui(BASE.pad)
  const cardWidth = Math.max(ui(300), the_min(ui(BASE.card), w - margin * 2))
  const cardHeight = pad + ui(198) + ui(46) + pad
  const roomTop = headerBottom + ui(24)
  const roomBottom = footer.y - ui(22)
  const cardY = Math.max(roomTop, Math.round(roomTop + Math.max(0, (roomBottom - roomTop - cardHeight) / 2)))
  const card = {
    x: Math.round((w - cardWidth) / 2),
    y: cardY,
    width: cardWidth,
    height: cardHeight,
    pad,
  }
  const innerLeft = card.x + pad
  const innerRight = card.x + card.width - pad
  const innerWidth = Math.max(1, innerRight - innerLeft)
  const buttonHeight = ui(46)
  const button = { x: innerLeft, y: cardY + pad + ui(198), width: innerWidth, height: buttonHeight }
  const rule = { x: innerLeft, y: cardY + pad + ui(78), width: innerWidth }
  const sizes = {
    kicker: ui(BASE.kicker),
    label: ui(BASE.label),
    value: ui(BASE.value),
    status: ui(BASE.status),
    hint: ui(BASE.hint),
    button: ui(BASE.button),
  }
  const menuWidth = the_min(ui(240), innerWidth)
  const menuRow = ui(34)
  const menuPad = ui(10)
  const menuHeight = menuPad * 2 + ui(18) + menuRow * MENU_ITEMS.length
  const menu = {
    x: Math.max(margin, innerRight - menuWidth),
    y: Math.max(margin, footer.y - ui(24) - menuHeight),
    width: menuWidth,
    height: menuHeight,
    row: menuRow,
    pad: menuPad,
    label: ui(18),
  }
  return {
    width: w,
    height: h,
    scale: s,
    ui,
    margin,
    wordmark: { title, tagline: taglineText },
    mark,
    title: titleBox,
    tagline,
    headerBottom,
    card,
    inner: { left: innerLeft, right: innerRight, width: innerWidth },
    sizes,
    rule,
    button,
    footer,
    menu,
    dots: Math.max(8, the_min(MAX_DOTS,
      Math.floor(innerWidth / Math.max(1, Math.round(sizes.value * 0.62))))),
    rows: {
      kicker: cardY + pad,
      userLabel: cardY + pad + ui(24),
      userValue: cardY + pad + ui(40),
      passLabel: cardY + pad + ui(102),
      passValue: cardY + pad + ui(118),
      status: cardY + pad + ui(162),
    },
  }
}

const run = (id, face, text, x, y, size, tone, limit) =>
  ({ id, face, text, x, y, size, tone, limit })

const right_run = (id, face, text, right, y, size, tone) =>
  ({ id, face, text, right, y, size, tone, limit: right })

const footer_text = 'TAB switch user      F10 power      ESC console'

const user_hint = (model) =>
  model.users.length > 1 ? `TAB  ${model.index + 1} / ${model.users.length}` : 'TAB  USER'

const user_runs = (layout, model) => {
  const valueY = layout.rows.userValue
  const hintY = valueY + Math.round(layout.sizes.value * 0.34)
  return [
    run('user-label', 'body', 'USER', layout.inner.left, layout.rows.userLabel,
      layout.sizes.label, 'dim', layout.inner.right),
    run('user-value', 'body', String(current_user(model).name ?? ''), layout.inner.left, valueY,
      layout.sizes.value, 'text', layout.inner.right - layout.ui(HINT_ROOM)),
    right_run('user-hint', 'body', user_hint(model), layout.inner.right, hintY,
      layout.sizes.hint, 'dim'),
  ]
}

const password_runs = (layout, model) => {
  const masked = masked_of(model.password).slice(0, layout.dots)
  return [
    run('pass-label', 'body', 'PASSWORD', layout.inner.left, layout.rows.passLabel,
      layout.sizes.label, 'dim', layout.inner.right),
    ...(masked === '' ? [] : [run('password', 'body', masked, layout.inner.left, layout.rows.passValue,
      layout.sizes.value, 'accent', layout.inner.right)]),
  ]
}

const menu_runs = (layout, model) => {
  const left = layout.menu.x + layout.menu.pad
  const limit = layout.menu.x + layout.menu.width - layout.menu.pad
  const label = run('menu-label', 'body', 'POWER', left, layout.menu.y + layout.menu.pad,
    layout.sizes.label, 'violet', limit)
  const items = MENU_ITEMS.map((item, index) => {
    const top = layout.menu.y + layout.menu.pad + layout.menu.label + index * layout.menu.row
    const y = top + Math.round((layout.menu.row - layout.sizes.hint * 1.2) / 2)
    const tone = index === model.menuIndex ? 'text' : 'dim'
    return run(`menu:${item.action}`, 'body', item.label, left, y, layout.sizes.hint, tone, limit)
  })
  return [label, ...items]
}

export const greeter_runs = (layout, model) => {
  const runs = [
    run('title', 'display', layout.wordmark.title, layout.title.x, layout.title.y,
      layout.title.size, 'text', layout.title.limit),
    run('tagline', 'body', layout.wordmark.tagline, layout.tagline.x, layout.tagline.y,
      layout.tagline.size, 'dim', layout.tagline.limit),
    run('kicker', 'body', 'SIGN IN', layout.inner.left, layout.rows.kicker,
      layout.sizes.kicker, 'accent', layout.inner.right),
    ...user_runs(layout, model),
    ...password_runs(layout, model),
    run('status', 'body', String(model.message ?? ''), layout.inner.left + layout.ui(16),
      layout.rows.status, layout.sizes.status, model.tone, layout.inner.right),
    {
      id: 'button',
      face: 'body',
      text: model.busy ? 'VERIFYING\u2026' : 'SIGN IN   ENTER',
      center: layout.button.x + layout.button.width / 2,
      y: layout.button.y + Math.round((layout.button.height - layout.sizes.button * 1.2) / 2),
      size: layout.sizes.button,
      tone: 'button',
      limit: layout.button.x + layout.button.width,
    },
    run('footer', 'body', footer_text, layout.footer.x, layout.footer.y,
      layout.footer.size, 'dim', layout.footer.right),
    right_run('footer-right', 'body', 'dominux login', layout.footer.right, layout.footer.y,
      layout.footer.size, 'violet'),
  ]
  if (model.menu === true) runs.push(...menu_runs(layout, model))
  return runs
}

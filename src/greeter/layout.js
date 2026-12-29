import { current_session, current_user, masked_of, MENU_ITEMS } from './model.js'
export const WORDMARK = Object.freeze({ title: 'dominux', tagline: 'X11  \u00b7  DRM  \u00b7  VULKAN' })
const BASE = Object.freeze({
  mark: 40,
  title: 54,
  min_title: 24,
  tagline: 12,
  kicker: 11,
  label: 11,
  value: 22,
  session: 18,
  status: 12,
  hint: 11,
  button: 13,
  card: 640,
  pad: 30,
})
const GLYPH_RATIO = 0.62, MAX_DOTS = 64, HINT_ROOM = 110
const run = (id, face, text, x, y, size, tone, limit) => ({ id, face, text, x, y, size, tone, limit })
const right_run = (id, face, text, right, y, size, tone) => ({ id, face, text, right, y, size, tone, limit: right })
const footer_text = 'TAB user      LEFT/RIGHT session      F10 power'
const user_hint = (model) => (model.users.length > 1 ? `TAB  ${model.index + 1} / ${model.users.length}` : 'TAB  USER')
const session_hint = (model) =>
  model.sessions.length > 1 ? `LEFT/RIGHT  ${model.sessionIndex + 1} / ${model.sessions.length}` : 'SESSION'
const title_size = (ui, width, margin, mark, title) => {
  const room = Math.max(1, width - margin * 2 - mark - ui(18))
  return Math.max(
    ui(BASE.min_title),
    Math.min(ui(BASE.title), Math.floor(room / Math.max(1, title.length * GLYPH_RATIO))),
  )
}
const overflows = (layout) => layout.card.y + layout.card.height > layout.footer.y - layout.ui(8)
export const greeter_layout = (options = {}) => {
  let scale = Math.max(0.5, Number(options.scale) || 1), layout = layout_at(options, scale)
  for (let attempt = 0; attempt < 16 && overflows(layout); attempt++) {
    const next = Math.max(0.5, scale * 0.93)
    if (next === scale) break
    scale = next
    layout = layout_at(options, scale)
  }
  return layout
}
const layout_at = ({ width, height, text = WORDMARK } = {}, scale) => {
  const w = Math.max(1, Math.floor(width)),
    h = Math.max(1, Math.floor(height)),
    s = Math.max(0.5, Number(scale) || 1),
    ui = (value) => Math.max(1, Math.round(value * s))
  const margin = Math.max(ui(18), Math.round(Math.min(w, h) * 0.045)),
    title = String(text?.title ?? WORDMARK.title),
    taglineText = String(text?.tagline ?? WORDMARK.tagline)
  const markSize = ui(BASE.mark),
    mark = {
      x: margin,
      y: margin,
      size: markSize,
      offset: Math.round(markSize * 0.38),
      third: Math.round(markSize * 0.74),
    }
  const titleSize = title_size(ui, w, margin, markSize, title),
    titleBox = { x: margin + markSize + ui(18), y: margin, size: titleSize, limit: w - margin }
  const taglineSize = ui(BASE.tagline), taglineY = margin + Math.round(titleSize * 1.05)
  const tagline = { x: titleBox.x, y: taglineY, size: taglineSize, limit: w - margin },
    headerBottom = taglineY + Math.round(taglineSize * 1.6)
  const footer = { x: margin, right: w - margin, y: h - margin - ui(18), size: ui(BASE.hint) }
  const pad = ui(BASE.pad),
    cardWidth = Math.max(ui(300), Math.min(ui(BASE.card), w - margin * 2)),
    cardHeight = pad + ui(228) + ui(46) + pad
  const roomTop = headerBottom + ui(24),
    roomBottom = footer.y - ui(22),
    cardY = Math.max(roomTop, Math.round(roomTop + Math.max(0, (roomBottom - roomTop - cardHeight) / 2)))
  const card = { x: Math.round((w - cardWidth) / 2), y: cardY, width: cardWidth, height: cardHeight, pad }
  const innerLeft = card.x + pad,
    innerRight = card.x + card.width - pad,
    innerWidth = Math.max(1, innerRight - innerLeft)
  const button = { x: innerLeft, y: cardY + pad + ui(228), width: innerWidth, height: ui(46) },
    rule = { x: innerLeft, y: cardY + pad + ui(120), width: innerWidth }
  const sizes = {
    kicker: ui(BASE.kicker),
    label: ui(BASE.label),
    value: ui(BASE.value),
    session: ui(BASE.session),
    status: ui(BASE.status),
    hint: ui(BASE.hint),
    button: ui(BASE.button),
  }
  const menuWidth = Math.min(ui(240), innerWidth),
    menuRow = ui(34),
    menuPad = ui(10),
    menuHeight = menuPad * 2 + ui(18) + menuRow * MENU_ITEMS.length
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
    sessionBox: {
      x: innerLeft,
      y: cardY + pad + ui(74),
      width: innerWidth,
      height: ui(46),
    },
    dots: Math.max(8, Math.min(MAX_DOTS, Math.floor(innerWidth / Math.max(1, Math.round(sizes.value * 0.62))))),
    rows: {
      kicker: cardY + pad,
      userLabel: cardY + pad + ui(24),
      userValue: cardY + pad + ui(40),
      sessionLabel: cardY + pad + ui(78),
      sessionValue: cardY + pad + ui(92),
      passLabel: cardY + pad + ui(138),
      passValue: cardY + pad + ui(154),
      status: cardY + pad + ui(194),
    },
  }
}
const user_runs = (layout, model) => {
  const valueY = layout.rows.userValue, hintY = valueY + Math.round(layout.sizes.value * 0.34)
  return [
    run(
      'user-label',
      'body',
      'USER',
      layout.inner.left,
      layout.rows.userLabel,
      layout.sizes.label,
      'dim',
      layout.inner.right,
    ),
    run(
      'user-value',
      'body',
      String(current_user(model).name ?? ''),
      layout.inner.left,
      valueY,
      layout.sizes.value,
      'text',
      layout.inner.right - layout.ui(HINT_ROOM),
    ),
    right_run('user-hint', 'body', user_hint(model), layout.inner.right, hintY, layout.sizes.hint, 'dim'),
  ]
}
const session_runs = (layout, model) => {
  const session = current_session(model), valueY = layout.rows.sessionValue,
    hintY = valueY + Math.round(layout.sizes.session * 0.34)
  return [
    run(
      'session-label',
      'body',
      'SESSION',
      layout.inner.left,
      layout.rows.sessionLabel,
      layout.sizes.label,
      'dim',
      layout.inner.right,
    ),
    run(
      'session-value',
      'body',
      String(session.label ?? session.name ?? ''),
      layout.inner.left,
      valueY,
      layout.sizes.session,
      'text',
      layout.inner.right - layout.ui(HINT_ROOM),
    ),
    right_run('session-hint', 'body', session_hint(model), layout.inner.right, hintY, layout.sizes.hint, 'dim'),
  ]
}
export const session_click = (layout, x, y) => {
  const box = layout.sessionBox
  if (x < box.x || x >= box.x + box.width || y < box.y || y >= box.y + box.height) return 0
  return x < box.x + box.width / 2 ? -1 : 1
}
const password_runs = (layout, model) => {
  const masked = masked_of(model.password).slice(0, layout.dots)
  return [
    run(
      'pass-label',
      'body',
      'PASSWORD',
      layout.inner.left,
      layout.rows.passLabel,
      layout.sizes.label,
      'dim',
      layout.inner.right,
    ),
    ...(masked === '' ? [] : [
      run(
        'password',
        'body',
        masked,
        layout.inner.left,
        layout.rows.passValue,
        layout.sizes.value,
        'accent',
        layout.inner.right,
      ),
    ]),
  ]
}
const menu_runs = (layout, model) => {
  const left = layout.menu.x + layout.menu.pad, limit = layout.menu.x + layout.menu.width - layout.menu.pad
  return [
    run('menu-label', 'body', 'POWER', left, layout.menu.y + layout.menu.pad, layout.sizes.label, 'violet', limit),
    ...MENU_ITEMS.map((item, index) => {
      const top = layout.menu.y + layout.menu.pad + layout.menu.label + index * layout.menu.row
      const y = top + Math.round((layout.menu.row - layout.sizes.hint * 1.2) / 2)
      return run(
        `menu:${item.action}`,
        'body',
        item.label,
        left,
        y,
        layout.sizes.hint,
        index === model.menuIndex ? 'text' : 'dim',
        limit,
      )
    }),
  ]
}
export const greeter_runs = (layout, model) => {
  const runs = [
    run(
      'title',
      'display',
      layout.wordmark.title,
      layout.title.x,
      layout.title.y,
      layout.title.size,
      'text',
      layout.title.limit,
    ),
    run(
      'tagline',
      'body',
      layout.wordmark.tagline,
      layout.tagline.x,
      layout.tagline.y,
      layout.tagline.size,
      'dim',
      layout.tagline.limit,
    ),
    run(
      'kicker',
      'body',
      'SIGN IN',
      layout.inner.left,
      layout.rows.kicker,
      layout.sizes.kicker,
      'accent',
      layout.inner.right,
    ),
    ...user_runs(layout, model),
    ...session_runs(layout, model),
    ...password_runs(layout, model),
    run(
      'status',
      'body',
      String(model.message ?? ''),
      layout.inner.left + layout.ui(16),
      layout.rows.status,
      layout.sizes.status,
      model.tone,
      layout.inner.right,
    ),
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
    run(
      'footer',
      'body',
      footer_text,
      layout.footer.x,
      layout.footer.y,
      layout.footer.size,
      'dim',
      layout.footer.right,
    ),
    right_run(
      'footer-right',
      'body',
      'dominux login',
      layout.footer.right,
      layout.footer.y,
      layout.footer.size,
      'violet',
    ),
  ]
  if (model.menu === true) runs.push(...menu_runs(layout, model))
  return runs
}

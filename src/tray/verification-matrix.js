export const VERIFY_SCALES = Object.freeze([
  Object.freeze({ id: '1x', scaleMilli: 1000, ratio: 1 }),
  Object.freeze({ id: '1.5x', scaleMilli: 1500, ratio: 1.5 }),
  Object.freeze({ id: '2x', scaleMilli: 2000, ratio: 2 }),
])

export const ICON_APPS = Object.freeze([
  Object.freeze({
    id: 'appindicator',
    app: 'libappindicator/libayatana app indicator',
    transport: 'sni',
    menu: 'dbusmenu',
    checks: ['IconPixmap target size', 'IconName theme lookup', 'attention/overlay compositing'],
    fixture: 'tray-matrix: icon scaling',
  }),
  Object.freeze({
    id: 'qt',
    app: 'Qt5/Qt6 QSystemTrayIcon',
    transport: 'sni',
    menu: 'dbusmenu',
    checks: ['network-order ARGB IconPixmap', 'ItemIsMenu/ContextMenu', 'HiDPI target selection'],
    fixture: 'tray-matrix: icon scaling',
  }),
  Object.freeze({
    id: 'electron',
    app: 'Electron/Chromium tray',
    transport: 'sni',
    menu: 'dbusmenu',
    checks: ['raster IconPixmap', 'NewIcon/NewStatus refresh', 'wheel Scroll'],
    fixture: 'tray-matrix: icon scaling',
  }),
])

export const DYNAMIC_MENU_APPS = Object.freeze([
  Object.freeze({
    id: 'nextcloud',
    app: 'Nextcloud',
    transport: 'sni',
    menu: 'dbusmenu',
    checks: ['recursive submenu', 'AboutToShow per node', 'toggle refresh after Event clicked'],
    fixture: 'tray-matrix: dynamic menus',
  }),
  Object.freeze({
    id: 'dropbox',
    app: 'Dropbox',
    transport: 'sni',
    menu: 'dbusmenu',
    checks: ['LayoutUpdated revision', 'AboutToShowGroup', 'opened/closed events'],
    fixture: 'tray-matrix: dynamic menus',
  }),
  Object.freeze({
    id: 'steam',
    app: 'Steam',
    transport: 'sni',
    menu: 'dbusmenu',
    checks: ['ItemsPropertiesUpdated patch', 'dynamic labels/icons', 'stale revision drop'],
    fixture: 'tray-matrix: dynamic menus',
  }),
])

export const XEMBED_APPS = Object.freeze([
  Object.freeze({
    id: 'gtk-status-icon',
    app: 'GtkStatusIcon',
    transport: 'xembed',
    menu: 'xembed message mode',
    checks: ['EMBEDDED_NOTIFY', 'missing _XEMBED_INFO defaults mapped', 'focus/activation'],
    fixture: 'tray-matrix: xembed fixtures',
  }),
  Object.freeze({
    id: 'wine',
    app: 'Wine systray',
    transport: 'xembed',
    menu: 'xembed balloon',
    checks: ['reparent unmap tolerance', 'early dock before map', 're-dock after undock'],
    fixture: 'tray-matrix: xembed fixtures',
  }),
  Object.freeze({
    id: 'java-swing',
    app: 'Java/Swing XTrayIconPeer',
    transport: 'xembed',
    menu: 'xembed focus',
    checks: ['request focus/focus next', 'modality and key grabs', 'SelectionClear release'],
    fixture: 'tray-matrix: xembed fixtures',
  }),
])

export const SERVICE_CASES = Object.freeze([
  Object.freeze({
    id: 'multi-output',
    app: 'Multi-output bar',
    transport: 'service',
    menu: 'per-bar menus',
    checks: ['SNI state on two bars', 'per-connection menu isolation', 'XEmbed primary only'],
    fixture: 'tray-matrix: service workers',
  }),
  Object.freeze({
    id: 'bar-restart',
    app: 'Bar restart while workers stay up',
    transport: 'service',
    menu: 'reconnect',
    checks: ['watcher/notify names retained', 'generation reset', 'icons re-sent after reconnect'],
    fixture: 'tray-matrix: service workers',
  }),
])

const icon_rows = ICON_APPS.flatMap((entry) =>
  VERIFY_SCALES.map((scale) => Object.freeze({
    ...entry,
    id: `${entry.id}-${scale.id}`,
    scaleMilli: scale.scaleMilli,
    scale: scale.ratio,
  })))

const fixed_rows = (entries) => entries.map((entry) => Object.freeze({ ...entry, scaleMilli: 1000, scale: 1 }))

export const VERIFICATION_MATRIX = Object.freeze([
  ...icon_rows,
  ...fixed_rows(DYNAMIC_MENU_APPS),
  ...fixed_rows(XEMBED_APPS),
  ...fixed_rows(SERVICE_CASES),
])

export const matrix_rows = () => [...VERIFICATION_MATRIX]

export const required_matrix_ids = () => [
  ...ICON_APPS.flatMap((entry) => VERIFY_SCALES.map((scale) => `${entry.id}-${scale.id}`)),
  ...DYNAMIC_MENU_APPS.map((entry) => entry.id),
  ...XEMBED_APPS.map((entry) => entry.id),
  ...SERVICE_CASES.map((entry) => entry.id),
]

export const checklist_lines = () =>
  VERIFICATION_MATRIX.map((row) => {
    const scale = row.transport === 'xembed' || row.transport === 'service'
      ? row.scaleMilli === 1000 ? '' : ` @${row.scale}x`
      : ` @${row.scale}x (${row.scaleMilli}milli)`
    const checks = row.checks.join('; ')
    return `- [ ] ${row.id} — ${row.app} [${row.transport}${scale}] — ${checks} — fixture: ${row.fixture}`
  })

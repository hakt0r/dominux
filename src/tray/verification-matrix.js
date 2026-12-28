const rows_of = (id, app, transport, menu, checks, fixture) => ({ id, app, transport, menu, checks, fixture })
export const VERIFY_SCALES = Object.freeze([
  Object.freeze({ id: '1x', scaleMilli: 1000, ratio: 1 }),
  Object.freeze({ id: '1.5x', scaleMilli: 1500, ratio: 1.5 }),
  Object.freeze({ id: '2x', scaleMilli: 2000, ratio: 2 }),
])
export const ICON_APPS = Object.freeze([
  Object.freeze(
    rows_of('appindicator', 'libappindicator/libayatana app indicator', 'sni', 'dbusmenu', [
      'IconPixmap target size',
      'IconName theme lookup',
      'attention/overlay compositing',
    ], 'tray-matrix: icon scaling'),
  ),
  Object.freeze(
    rows_of('qt', 'Qt5/Qt6 QSystemTrayIcon', 'sni', 'dbusmenu', [
      'network-order ARGB IconPixmap',
      'ItemIsMenu/ContextMenu',
      'HiDPI target selection',
    ], 'tray-matrix: icon scaling'),
  ),
  Object.freeze(
    rows_of('electron', 'Electron/Chromium tray', 'sni', 'dbusmenu', [
      'raster IconPixmap',
      'NewIcon/NewStatus refresh',
      'wheel Scroll',
    ], 'tray-matrix: icon scaling'),
  ),
])
export const DYNAMIC_MENU_APPS = Object.freeze([
  Object.freeze(
    rows_of('nextcloud', 'Nextcloud', 'sni', 'dbusmenu', [
      'recursive submenu',
      'AboutToShow per node',
      'toggle refresh after Event clicked',
    ], 'tray-matrix: dynamic menus'),
  ),
  Object.freeze(
    rows_of('dropbox', 'Dropbox', 'sni', 'dbusmenu', [
      'LayoutUpdated revision',
      'AboutToShowGroup',
      'opened/closed events',
    ], 'tray-matrix: dynamic menus'),
  ),
  Object.freeze(
    rows_of('steam', 'Steam', 'sni', 'dbusmenu', [
      'ItemsPropertiesUpdated patch',
      'dynamic labels/icons',
      'stale revision drop',
    ], 'tray-matrix: dynamic menus'),
  ),
])
export const XEMBED_APPS = Object.freeze([
  Object.freeze(
    rows_of('gtk-status-icon', 'GtkStatusIcon', 'xembed', 'xembed message mode', [
      'EMBEDDED_NOTIFY',
      'missing _XEMBED_INFO defaults mapped',
      'focus/activation',
    ], 'tray-matrix: xembed fixtures'),
  ),
  Object.freeze(
    rows_of('wine', 'Wine systray', 'xembed', 'xembed balloon', [
      'reparent unmap tolerance',
      'early dock before map',
      're-dock after undock',
    ], 'tray-matrix: xembed fixtures'),
  ),
  Object.freeze(
    rows_of('java-swing', 'Java/Swing XTrayIconPeer', 'xembed', 'xembed focus', [
      'request focus/focus next',
      'modality and key grabs',
      'SelectionClear release',
    ], 'tray-matrix: xembed fixtures'),
  ),
])
export const SERVICE_CASES = Object.freeze([
  Object.freeze(
    rows_of('multi-output', 'Multi-output bar', 'service', 'per-bar menus', [
      'SNI state on two bars',
      'per-connection menu isolation',
      'XEmbed primary only',
    ], 'tray-matrix: service workers'),
  ),
  Object.freeze(
    rows_of('bar-restart', 'Bar restart while workers stay up', 'service', 'reconnect', [
      'watcher/notify names retained',
      'generation reset',
      'icons re-sent after reconnect',
    ], 'tray-matrix: service workers'),
  ),
])
const icon_rows = ICON_APPS.flatMap((entry) =>
  VERIFY_SCALES.map((scale) =>
    Object.freeze({ ...entry, id: `${entry.id}-${scale.id}`, scaleMilli: scale.scaleMilli, scale: scale.ratio })
  )
)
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
    return `- [ ] ${row.id} — ${row.app} [${row.transport}${scale}] — ${
      row.checks.join('; ')
    } — fixture: ${row.fixture}`
  })

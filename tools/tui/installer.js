// installer — the guided install screen: plan, confirmation and the run.

import { DATA_DIR } from '../cli/paths.js'
import { paint, padRight, wrap } from './ansi.js'
import { palette } from './theme.js'

const row = (label, value) => paint(padRight(label, 10), { color: palette.dim }) + paint(value, { color: palette.text })

export const items = Object.freeze([
  { id: 'install-run', label: 'Install now', hint: 'Copy the runtime, units and launcher into your home directory. Nothing happens before you confirm.' },
  { id: 'back', label: 'Back', hint: 'Return without writing anything.' },
])

export const detail = (width) => [
  paint('PLAN', { color: palette.violet, bold: true }),
  '',
  row('target', `${DATA_DIR}/current`),
  row('units', 'systemd --user'),
  row('launcher', '~/.local/bin/dominux'),
  row('manifest', `${DATA_DIR}/manifest.json`),
  '',
  ...wrap('The wizard writes only inside your home directory. Press Enter on Install now to confirm; nothing happens before that.', width)
    .map((line) => paint(line, { color: palette.text })),
]

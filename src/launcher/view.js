import { metrics_of } from './metrics.js'
export const default_max_rows = 9
export const window_height = (max_rows = default_max_rows, milli = 1000) => {
  const metrics = metrics_of(milli), rows = Math.max(1, Number(max_rows) || default_max_rows)
  const height = metrics.margin * 2 + metrics.header + metrics.field + metrics.footer + rows * metrics.row
  return Math.max(metrics.min_height, Math.min(metrics.max_height, height))
}
export const view_height = (view = {}, milli = 1000) => {
  const metrics = metrics_of(milli), panes = Array.isArray(view.panes) ? view.panes : []
  let height = metrics.margin * 2 + metrics.header + metrics.footer + metrics.field
  if (view.dialog !== null && view.dialog !== undefined) {
    height += (view.dialog.rows ?? []).length * metrics.row
  } else {
    for (const pane of panes) {
      if (pane.active !== true) continue
      height += (pane.rows ?? []).length * metrics.row
      if (pane.form) height += (pane.form.fields ?? []).length * metrics.row
    }
  }
  return Math.max(metrics.min_height, Math.min(metrics.max_height, height))
}

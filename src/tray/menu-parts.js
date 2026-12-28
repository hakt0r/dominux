import { item, section } from './provider.js'
export const back_item = (action = 'nav:back', label = 'Back') => item({ action, label, icon: '󰁍', tone: 'dim' })
export const cancel_item = (action) => item({ action, label: 'Cancel', icon: '󰅖' })
export const confirm_sections = ({ verb, detail, confirm_action, cancel_action }) => [
  section('', [item({ kind: 'label', label: `${verb} now?`, detail, tone: 'warn' })]),
  section('', [
    item({ action: confirm_action, label: verb, icon: '󰗼', tone: 'warn' }),
    cancel_item(cancel_action),
  ]),
]

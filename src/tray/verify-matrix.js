import { args } from 'rt:os'
import { checklist_lines, matrix_rows } from './verification-matrix.js'

const argv = args().slice(1)
const json = argv.includes('--json')

if (json) console.log(JSON.stringify(matrix_rows(), null, 2))
else console.log(checklist_lines().join('\n'))

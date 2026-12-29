import { exit } from 'rt:os'
import { main } from './cli/main.js'
export { main }
const code = await main()
exit(code)

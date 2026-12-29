import { VERSION } from '../../src/version.js'
export { VERSION }
export const wants_version = (verb, flags) => verb === 'version' || flags.version === true
export const print_version = () => {
  console.log(VERSION)
  return 0
}

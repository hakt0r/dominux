import { readFile } from 'rt:io'
import { SOURCE_SHARE } from './layout.js'
import { the_error } from '../../src/async.js'
export const PAM_PATH = '/etc/pam.d/dominux'
const PAM_SOURCE = `${SOURCE_SHARE}/systemd/pam.d/dominux`
export const read_pam_service = () => readFile(PAM_SOURCE, { encoding: 'utf8' }).catch(the_error)

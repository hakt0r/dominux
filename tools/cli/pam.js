// pam — the PAM service file rt:auth logs in with, and where it belongs.

import { readFile } from 'rt:io'
import { SOURCE_SHARE } from './layout.js'

export const PAM_PATH = '/etc/pam.d/dominux'
const PAM_SOURCE = `${SOURCE_SHARE}/systemd/pam.d/dominux`

const the_error = (error) => error

export const read_pam_service = () => readFile(PAM_SOURCE, { encoding: 'utf8' }).catch(the_error)

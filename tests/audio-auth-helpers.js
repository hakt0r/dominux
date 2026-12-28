import { assert, test } from 'test:runner'
import {
  COMMAND_AUTH,
  COOKIE_LENGTH,
  ERROR_VERSION,
  PROTOCOL_FLAG_MEMFD,
  PROTOCOL_FLAG_SHM,
  PROTOCOL_VERSION,
} from '../src/audio/pulse/constants.js'
import {
  authorize_peer,
  constant_time_equal,
  cookie_path,
  cookie_plan,
  create_server_handshake,
  encode_auth_reply,
  encode_auth_request,
  encode_client_name,
  encode_error_reply,
  new_cookie,
  pack_version,
  parse_auth_request,
  random_server_cookie,
  step_handshake,
  unpack_version,
} from '../src/audio/pulse/auth.js'
import { plist_get_string } from '../src/audio/pulse/proplist.js'
import { create_writer } from '../src/audio/pulse/tagstruct.js'

export const TO_HEX = (bytes) => [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join(' ')
export const BYTES = (values) => Uint8Array.from(values)
export const COOKIE = Uint8Array.from({ length: COOKIE_LENGTH }, (_, index) => index)
export const concat = (left, right) => {
  const out = new Uint8Array(left.length + right.length)
  out.set(left)
  out.set(right, left.length)
  return out
}

export const handshake_of = (options = {}) =>
  create_server_handshake({
    cookie: COOKIE,
    peer_uid: 1000,
    server_uid: 1000,
    server_version: 35,
    client_index: 7,
    server_cookie: 0x11223344,
    ...options,
  })

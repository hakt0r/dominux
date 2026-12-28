export const AVCTP_PSM = 23
export const AVCTP_BROWSING_PSM = 27
export const AVCTP_HEADER_BYTES = 3
export const AVCTP_PID_AVRCP = 0x110e
export const AVCTP_PID_BROWSING = 0x110c

export const AVCTP_PACKET_TYPE = Object.freeze({
  SINGLE: 0,
  START: 1,
  CONTINUE: 2,
  END: 3,
})

export const AVCTP_CTYPE = Object.freeze({
  COMMAND: 0,
  RESPONSE: 1,
  NOTIFY: 2,
  IMPLEMENTED: 3,
})

export const AVC_SUBUNIT_TYPE = Object.freeze({
  PANEL: 0x09,
  UNIT: 0x1f,
})

export const AVC_SUBUNIT_ID = Object.freeze({
  PANEL: 0x00,
  UNIT: 0x07,
})

export const AVRCP_OPCODE = Object.freeze({
  GET_CAPABILITIES: 0x10,
  GET_PLAY_STATUS: 0x30,
  REGISTER_NOTIFICATION: 0x31,
  REQUEST_CONTINUING_RESPONSE: 0x40,
  ABORT_CONTINUING_RESPONSE: 0x41,
  SET_ABSOLUTE_VOLUME: 0x50,
  PASS_THROUGH: 0x7c,
  UNIT_INFO: 0x30,
  SUBUNIT_INFO: 0x31,
})

export const AVRCP_EVENT = Object.freeze({
  PLAYBACK_STATUS_CHANGED: 0x02,
  TRACK_CHANGED: 0x05,
  PLAYER_APPLICATION_SETTING_CHANGED: 0x08,
  NOW_PLAYING_CONTENT_CHANGED: 0x09,
  AVAILABLE_PLAYERS_CHANGED: 0x0a,
  ADDRESSED_PLAYER_CHANGED: 0x0b,
  UIDS_CHANGED: 0x0c,
  VOLUME_CHANGED: 0x0d,
})

export const AVRCP_PLAY_STATUS = Object.freeze({
  STOPPED: 0,
  PLAYING: 1,
  PAUSED: 2,
  FWD_SEEK: 3,
  REV_SEEK: 4,
  ERROR: 0xff,
})

export const AVRCP_PLAY_STATUS_NAME = Object.freeze({
  0: 'stopped',
  1: 'playing',
  2: 'paused',
  3: 'forward-seek',
  4: 'reverse-seek',
  255: 'error',
})

export const AVRCP_PASS_THROUGH = Object.freeze({
  SELECT: 0x00,
  UP: 0x01,
  DOWN: 0x02,
  LEFT: 0x03,
  RIGHT: 0x04,
  ENTER: 0x05,
  VOLUME_UP: 0x41,
  VOLUME_DOWN: 0x42,
  PLAY: 0x44,
  STOP: 0x45,
  PAUSE: 0x46,
  RECORD: 0x47,
  REWIND: 0x48,
  FAST_FORWARD: 0x49,
  NEXT: 0x4b,
  PREVIOUS: 0x4c,
})

export const AVRCP_PASS_THROUGH_STATE = Object.freeze({
  PRESSED: 0x00,
  RELEASED: 0x01,
})

export const AVRCP_VOLUME_MAX = 127
export const AVRCP_VOLUME_MILLI_MAX = 1000

export const OBEX_VERSION = 0x10
export const OBEX_DEFAULT_PACKET_SIZE = 0x1000
export const OBEX_FINAL = 0x80

export const OBEX_OP = Object.freeze({
  CONNECT: 0x00,
  DISCONNECT: 0x01,
  PUT: 0x02,
  GET: 0x03,
  SETPATH: 0x05,
  ABORT: 0x7f,
})

export const OBEX_RESPONSE = Object.freeze({
  CONTINUE: 0x90,
  OK: 0xa0,
  CREATED: 0xa1,
  ACCEPTED: 0xa2,
  NON_AUTHORITATIVE: 0xa3,
  NO_CONTENT: 0xa4,
  RESET_CONTENT: 0xa5,
  PARTIAL_CONTENT: 0xa6,
  MULTIPLE_CHOICES: 0xb0,
  MOVED_PERMANENTLY: 0xb1,
  BAD_REQUEST: 0xc0,
  NOT_IMPLEMENTED: 0xc1,
  FORBIDDEN: 0xc3,
  NOT_FOUND: 0xc4,
  NOT_ACCEPTABLE: 0xc6,
  INTERNAL_ERROR: 0xd0,
})

export const OBEX_RESPONSE_NAME = Object.freeze({
  0x90: 'Continue',
  0xa0: 'Ok',
  0xa1: 'Created',
  0xa2: 'Accepted',
  0xa3: 'NonAuthoritative',
  0xa4: 'NoContent',
  0xa5: 'ResetContent',
  0xa6: 'PartialContent',
  0xb0: 'MultipleChoices',
  0xb1: 'MovedPermanently',
  0xc0: 'BadRequest',
  0xc1: 'NotImplemented',
  0xc3: 'Forbidden',
  0xc4: 'NotFound',
  0xc6: 'NotAcceptable',
  0xd0: 'InternalError',
})

export const OBEX_HEADER = Object.freeze({
  COUNT: 0xc0,
  NAME: 0x01,
  DESCRIPTION: 0x05,
  TYPE: 0x42,
  TARGET: 0x46,
  BODY: 0x48,
  END_OF_BODY: 0x49,
  WHO: 0x4a,
  APP_PARAMETERS: 0x4c,
  AUTH_CHALLENGE: 0x4d,
  AUTH_RESPONSE: 0x4e,
  CONNECTION_ID: 0xcb,
  LENGTH: 0xc3,
  TIME: 0xc4,
})

export const OBEX_HEADER_NAME = Object.freeze({
  0x01: 'Name',
  0x05: 'Description',
  0x42: 'Type',
  0x46: 'Target',
  0x48: 'Body',
  0x49: 'EndOfBody',
  0x4a: 'Who',
  0x4c: 'AppParameters',
  0x4d: 'AuthChallenge',
  0x4e: 'AuthResponse',
  0xc0: 'Count',
  0xc3: 'Length',
  0xcb: 'ConnectionId',
  0xc4: 'Time',
})

export const OBEX_SETPATH = Object.freeze({
  BACKUP: 0x01,
  NOCREATE: 0x02,
})

export const OBEX_UUIDS = Object.freeze({
  OBEX: '00001105-0000-1000-8000-00805f9b34fb',
  OBEX_FILE_TRANSFER: '00001106-0000-1000-8000-00805f9b34fb',
  OBEX_OBJECT_PUSH: '0000110a-0000-1000-8000-00805f9b34fb',
  FTP: '00001106-0000-1000-8000-00805f9b34fb',
  OPP: '00001105-0000-1000-8000-00805f9b34fb',
})

export const OBEX_PSM = 0x0003
export const OBEX_RESPONSE_MESSAGES = Object.freeze({
  0xc0: 'bad request',
  0xc1: 'not implemented',
  0xc3: 'forbidden',
  0xc4: 'not found',
  0xc6: 'not acceptable',
  0xd0: 'internal server error',
})

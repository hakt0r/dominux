// MIT-SHM 1.2 minor opcodes, completion event and segment error.

export const MIT_SHM = Object.freeze({
  QueryVersion: 0,
  Attach: 1,
  Detach: 2,
  PutImage: 3,
  GetImage: 4,
  CreatePixmap: 5,
  AttachFd: 6,
  CreateSegment: 7,
})

export const MIT_SHM_ERROR = Object.freeze({
  BadSeg: 0,
})

export const MIT_SHM_EVENT = Object.freeze({
  Completion: 0,
})

export const MIT_SHM_NAME = 'MIT-SHM'
export const MIT_SHM_VERSION = Object.freeze({ major: 1, minor: 2 })

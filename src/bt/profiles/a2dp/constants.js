export const AVDTP_PSM = 25
export const AVDTP_SIGNAL_HEADER_BYTES = 4

export const AVDTP_PACKET_TYPE = Object.freeze({
  SINGLE: 0x00,
  START: 0x01,
  CONTINUE: 0x02,
  END: 0x03,
})

export const AVDTP_MESSAGE_TYPE = Object.freeze({
  COMMAND: 0x00,
  GENERAL_REJECT: 0x01,
  ACCEPT: 0x02,
  REJECT: 0x03,
})

export const AVDTP_SIGNAL = Object.freeze({
  DISCOVER: 0x0001,
  GET_CAPABILITIES: 0x0002,
  SET_CONFIGURATION: 0x0003,
  GET_CONFIGURATION: 0x0004,
  RECONFIGURE: 0x0005,
  OPEN: 0x0006,
  START: 0x0007,
  CLOSE: 0x0008,
  SUSPEND: 0x0009,
  ABORT: 0x000a,
  SECURITY_CONTROL: 0x000b,
  GET_ALL_CAPABILITIES: 0x000c,
  DELAY_REPORT: 0x000d,
})

export const AVDTP_SIGNAL_NAME = Object.freeze(
  Object.fromEntries(Object.entries(AVDTP_SIGNAL).map(([name, value]) => [value, name])),
)

export const AVDTP_ERROR = Object.freeze({
  BAD_HEADER_FORMAT: 0x01,
  BAD_LENGTH: 0x11,
  BAD_ACP_SEID: 0x12,
  SEP_IN_USE: 0x13,
  SEP_NOT_IN_USE: 0x14,
  BAD_SERV_CATEGORY: 0x17,
  BAD_PAYLOAD_FORMAT: 0x18,
  NOT_SUPPORTED_COMMAND: 0x19,
  INVALID_STATE: 0x1a,
  BAD_USE_OF_MARKER: 0x1d,
  BAD_MEDIA_TRANSPORT_FORMAT: 0x1f,
  BAD_RECOVERY_FORMAT: 0x22,
  BAD_ROHC_FORMAT: 0x23,
  BAD_CP_FORMAT: 0x24,
  BAD_MULTIPLEX_FORMAT: 0x25,
  BAD_CODEC_FORMAT: 0x26,
  BAD_CONTENT_PROTECTION_FORMAT: 0x27,
  BAD_ACCEPTS: 0x29,
  BAD_DELAY_REPORTING_FORMAT: 0x2c,
  TIMEOUT: 0x1100,
  ABORT: 0x1101,
})

export const AVDTP_ERROR_NAME = Object.freeze({
  [AVDTP_ERROR.BAD_HEADER_FORMAT]: 'BadHeaderFormat',
  [AVDTP_ERROR.BAD_LENGTH]: 'BadLength',
  [AVDTP_ERROR.BAD_ACP_SEID]: 'BadAcpSeid',
  [AVDTP_ERROR.SEP_IN_USE]: 'SepInUse',
  [AVDTP_ERROR.SEP_NOT_IN_USE]: 'SepNotInUse',
  [AVDTP_ERROR.BAD_SERV_CATEGORY]: 'BadServiceCategory',
  [AVDTP_ERROR.BAD_PAYLOAD_FORMAT]: 'BadPayloadFormat',
  [AVDTP_ERROR.NOT_SUPPORTED_COMMAND]: 'NotSupportedCommand',
  [AVDTP_ERROR.INVALID_STATE]: 'InvalidState',
  [AVDTP_ERROR.BAD_USE_OF_MARKER]: 'BadUseOfMarker',
  [AVDTP_ERROR.BAD_MEDIA_TRANSPORT_FORMAT]: 'BadMediaTransportFormat',
  [AVDTP_ERROR.BAD_RECOVERY_FORMAT]: 'BadRecoveryFormat',
  [AVDTP_ERROR.BAD_ROHC_FORMAT]: 'BadRohcFormat',
  [AVDTP_ERROR.BAD_CP_FORMAT]: 'BadCpFormat',
  [AVDTP_ERROR.BAD_MULTIPLEX_FORMAT]: 'BadMultiplexFormat',
  [AVDTP_ERROR.BAD_CODEC_FORMAT]: 'BadCodecFormat',
  [AVDTP_ERROR.BAD_CONTENT_PROTECTION_FORMAT]: 'BadContentProtectionFormat',
  [AVDTP_ERROR.BAD_ACCEPTS]: 'BadAccepts',
  [AVDTP_ERROR.BAD_DELAY_REPORTING_FORMAT]: 'BadDelayReportingFormat',
  [AVDTP_ERROR.TIMEOUT]: 'Timeout',
  [AVDTP_ERROR.ABORT]: 'Aborted',
})

export const MEDIA_TYPE = Object.freeze({ AUDIO: 0x00 })
export const SEP_TYPE = Object.freeze({ SOURCE: 0x00, SINK: 0x01 })

export const SERVICE_CATEGORY = Object.freeze({
  MEDIA_CODEC: 0x01,
  MEDIA_TRANSPORT: 0x02,
  REPORTING: 0x03,
  RECOVERY: 0x04,
  CONTENT_PROTECTION: 0x05,
  HEADER_COMPRESSION: 0x06,
  MULTIPLEXING: 0x07,
  DELAY_REPORTING: 0x0a,
})

export const STREAM_STATE = Object.freeze({
  IDLE: 'idle',
  CONFIGURED: 'configured',
  OPEN: 'open',
  STREAMING: 'streaming',
  CLOSING: 'closing',
  ABORTING: 'aborting',
})

export const CODEC_TYPE = Object.freeze({ SBC: 0x00 })
export const SBC_SAMPLING_FREQUENCY = Object.freeze([16000, 32000, 44100, 48000])
export const SBC_CHANNEL_MODES = Object.freeze(['mono', 'dual_channel', 'stereo', 'joint_stereo'])
export const SBC_BLOCKS = Object.freeze([4, 8, 12, 16])
export const SBC_SUBBANDS = Object.freeze([4, 8])
export const SBC_ALLOCATION_METHODS = Object.freeze(['snr', 'loudness'])

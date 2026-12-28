export const SPA_ID_INVALID = 0xffffffff, SPA_DICT_NONE = SPA_ID_INVALID
export const SPA_TYPE_None = 1, SPA_TYPE_Bool = 2, SPA_TYPE_Id = 3, SPA_TYPE_Int = 4, SPA_TYPE_Long = 5
export const SPA_TYPE_Float = 6, SPA_TYPE_Double = 7, SPA_TYPE_String = 8, SPA_TYPE_Bytes = 9, SPA_TYPE_Rectangle = 10
export const SPA_TYPE_Fraction = 11, SPA_TYPE_Bitmap = 12, SPA_TYPE_Array = 13, SPA_TYPE_Struct = 14
export const SPA_TYPE_Object = 15, SPA_TYPE_Sequence = 16, SPA_TYPE_Pointer = 17, SPA_TYPE_Fd = 18, SPA_TYPE_Choice = 19
export const SPA_TYPE_COMMAND_Node = 0x30002
export const SPA_TYPE_OBJECT_PropInfo = 0x40001, SPA_TYPE_OBJECT_Props = 0x40002, SPA_TYPE_OBJECT_Format = 0x40003
export const SPA_TYPE_OBJECT_ParamBuffers = 0x40004, SPA_TYPE_OBJECT_ParamMeta = 0x40005
export const SPA_TYPE_OBJECT_ParamProfile = 0x40007
export const SPA_TYPE_OBJECT_ParamDict = 0x4000f
export const SPA_CHOICE_Range = 1, SPA_CHOICE_Step = 2, SPA_CHOICE_Enum = 3, SPA_CHOICE_Flags = 4
export const SPA_POD_PROP_FLAG_DROP = 1 << 5
export const SPA_PARAM_PropInfo = 1, SPA_PARAM_Props = 2, SPA_PARAM_EnumFormat = 3
export const SPA_PARAM_Format = 4, SPA_PARAM_Buffers = 5, SPA_PARAM_Meta = 6, SPA_PARAM_IO = 7
export const SPA_PARAM_ProcessLatency = 16
export const SPA_PARAM_INFO_READ = 1 << 1, SPA_PARAM_INFO_WRITE = 1 << 2
export const SPA_PARAM_INFO_READWRITE = SPA_PARAM_INFO_READ | SPA_PARAM_INFO_WRITE
export const SPA_MEDIA_TYPE_audio = 1, SPA_MEDIA_SUBTYPE_raw = 1
export const SPA_FORMAT_mediaType = 1, SPA_FORMAT_mediaSubtype = 2, SPA_FORMAT_AUDIO_format = 0x10001
export const SPA_FORMAT_AUDIO_flags = 0x10002, SPA_FORMAT_AUDIO_rate = 0x10003, SPA_FORMAT_AUDIO_channels = 0x10004
export const SPA_FORMAT_AUDIO_position = 0x10005
export const SPA_AUDIO_FORMAT_UNKNOWN = 0, SPA_AUDIO_FORMAT_S16_LE = 0x103, SPA_AUDIO_FORMAT_S16_BE = 0x104
export const SPA_AUDIO_FORMAT_S24_32_LE = 0x107, SPA_AUDIO_FORMAT_S24_32_BE = 0x108, SPA_AUDIO_FORMAT_S32_LE = 0x10b
export const SPA_AUDIO_FORMAT_S32_BE = 0x10c, SPA_AUDIO_FORMAT_S24_LE = 0x10f, SPA_AUDIO_FORMAT_F32_LE = 0x11b
export const SPA_AUDIO_FORMAT_F32_BE = 0x11c, SPA_AUDIO_FORMAT_F32 = SPA_AUDIO_FORMAT_F32_LE
export const SPA_AUDIO_FORMAT_F32P = 0x206, SPA_AUDIO_FORMAT_S16P = 0x202, SPA_AUDIO_FORMAT_S32P = 0x204
export const SPA_AUDIO_CHANNEL_MONO = 2
export const SPA_AUDIO_CHANNEL_FL = 3, SPA_AUDIO_CHANNEL_FR = 4, SPA_AUDIO_CHANNEL_FC = 5, SPA_AUDIO_CHANNEL_LFE = 6
export const SPA_AUDIO_CHANNEL_SL = 7, SPA_AUDIO_CHANNEL_SR = 8, SPA_AUDIO_CHANNEL_RC = 11, SPA_AUDIO_CHANNEL_RL = 12
export const SPA_AUDIO_CHANNEL_RR = 13, SPA_AUDIO_CHANNEL_AUX0 = 0x1000
export const SPA_PROP_volume = 0x10003, SPA_PROP_mute = 0x10004, SPA_PROP_channelVolumes = 0x10008
export const SPA_PROP_channelMap = 0x1000b, SPA_PROP_monitorMute = 0x1000c, SPA_PROP_monitorVolumes = 0x1000d
export const SPA_PROP_softMute = 0x1000f, SPA_PROP_softVolumes = 0x10010
export const SPA_PROP_INFO_id = 1, SPA_PROP_INFO_name = 2, SPA_PROP_INFO_type = 3, SPA_PROP_INFO_labels = 4
export const SPA_PROP_INFO_description = 7
export const SPA_PARAM_BUFFERS_buffers = 1, SPA_PARAM_BUFFERS_blocks = 2, SPA_PARAM_BUFFERS_size = 3
export const SPA_PARAM_BUFFERS_stride = 4, SPA_PARAM_BUFFERS_align = 5, SPA_PARAM_BUFFERS_dataType = 6
export const SPA_PARAM_BUFFERS_metaType = 7
export const SPA_PARAM_META_size = 2, SPA_PARAM_META_features = 3
export const SPA_PARAM_IO_size = 2, SPA_META_Busy = 7
export const SPA_IO_Buffers = 1, SPA_IO_Range = 2, SPA_IO_Clock = 3, SPA_IO_Latency = 4
export const SPA_IO_Position = 7, SPA_IO_RateMatch = 8, SPA_IO_Memory = 9
export const SPA_DATA_MemPtr = 1, SPA_DATA_MemFd = 2, SPA_DATA_DmaBuf = 3, SPA_DATA_MemId = 4
export const SPA_DATA_FLAG_READABLE = 1 << 0, SPA_DATA_FLAG_WRITABLE = 1 << 1, SPA_DATA_FLAG_MAPPABLE = 1 << 3
export const SPA_DATA_FLAG_READWRITE = SPA_DATA_FLAG_READABLE | SPA_DATA_FLAG_WRITABLE
export const SPA_STATUS_DRAINED = 1 << 3, SPA_NODE_FLAG_ASYNC = 1 << 6
export const SPA_NODE_COMMAND_Suspend = 0, SPA_NODE_COMMAND_Pause = 1, SPA_NODE_COMMAND_Start = 2
export const SPA_NODE_COMMAND_Flush = 5, SPA_NODE_COMMAND_Drain = 6, PW_MEMBLOCK_FLAG_WRITABLE = 1 << 1
export const PW_PERM_R = 0o400, PW_PERM_W = 0o200, PW_PERM_X = 0o100, PW_PERM_M = 0o010, PW_PERM_L = 0o020
export const PW_PERM_ALL = PW_PERM_R | PW_PERM_W | PW_PERM_X | PW_PERM_M
export const PW_NODE_PERM_MASK = PW_PERM_R | PW_PERM_W | PW_PERM_X | PW_PERM_M | PW_PERM_L
export const PW_PORT_PERM_MASK = PW_PERM_R | PW_PERM_X | PW_PERM_M, PW_ID_CLIENT = 1, PW_ID_ANY = 0xffffffff
export const PW_TYPE_INTERFACE_Core = 'PipeWire:Interface:Core'
export const PW_TYPE_INTERFACE_Registry = 'PipeWire:Interface:Registry'
export const PW_TYPE_INTERFACE_Module = 'PipeWire:Interface:Module'
export const PW_TYPE_INTERFACE_Factory = 'PipeWire:Interface:Factory'
export const PW_TYPE_INTERFACE_Client = 'PipeWire:Interface:Client', PW_TYPE_INTERFACE_Node = 'PipeWire:Interface:Node'
export const PW_TYPE_INTERFACE_Port = 'PipeWire:Interface:Port', PW_TYPE_INTERFACE_Link = 'PipeWire:Interface:Link'
export const PW_TYPE_INTERFACE_Metadata = 'PipeWire:Interface:Metadata'
export const PW_TYPE_INTERFACE_ClientNode = 'PipeWire:Interface:ClientNode'
export const PW_VERSION_CORE = 4, PW_VERSION_CLIENT = 3, PW_VERSION_REGISTRY = 3, PW_VERSION_FACTORY = 3
export const PW_VERSION_MODULE = 3, PW_VERSION_DEVICE = 3, PW_VERSION_NODE = 3, PW_VERSION_PORT = 3, PW_VERSION_LINK = 3
export const PW_VERSION_METADATA = 3, PW_VERSION_CLIENT_NODE = 6
export const PW_CORE_EVENT_INFO = 0, PW_CORE_EVENT_DONE = 1, PW_CORE_EVENT_PING = 2, PW_CORE_EVENT_ERROR = 3
export const PW_CORE_EVENT_REMOVE_ID = 4, PW_CORE_EVENT_BOUND_ID = 5, PW_CORE_EVENT_ADD_MEM = 6
export const PW_CORE_EVENT_BOUND_PROPS = 8, PW_CORE_METHOD_HELLO = 1, PW_CORE_METHOD_SYNC = 2, PW_CORE_METHOD_PONG = 3
export const PW_CORE_METHOD_ERROR = 4, PW_CORE_METHOD_GET_REGISTRY = 5, PW_CORE_METHOD_CREATE_OBJECT = 6
export const PW_CORE_METHOD_DESTROY = 7, PW_REGISTRY_EVENT_GLOBAL = 0, PW_REGISTRY_EVENT_GLOBAL_REMOVE = 1
export const PW_REGISTRY_METHOD_BIND = 1, PW_REGISTRY_METHOD_DESTROY = 2
export const PW_CLIENT_EVENT_INFO = 0, PW_CLIENT_EVENT_PERMISSIONS = 1
export const PW_CLIENT_METHOD_ERROR = 1, PW_CLIENT_METHOD_UPDATE_PROPERTIES = 2, PW_CLIENT_METHOD_GET_PERMISSIONS = 3
export const PW_CLIENT_METHOD_UPDATE_PERMISSIONS = 4
export const PW_MODULE_EVENT_INFO = 0, PW_FACTORY_EVENT_INFO = 0, PW_DEVICE_EVENT_INFO = 0, PW_DEVICE_EVENT_PARAM = 1
export const PW_NODE_EVENT_INFO = 0, PW_NODE_EVENT_PARAM = 1
export const PW_NODE_METHOD_SUBSCRIBE_PARAMS = 1, PW_NODE_METHOD_ENUM_PARAMS = 2, PW_NODE_METHOD_SET_PARAM = 3
export const PW_NODE_METHOD_SEND_COMMAND = 4, PW_PORT_EVENT_INFO = 0, PW_PORT_EVENT_PARAM = 1
export const PW_PORT_METHOD_SUBSCRIBE_PARAMS = 1, PW_PORT_METHOD_ENUM_PARAMS = 2, PW_LINK_EVENT_INFO = 0
export const PW_METADATA_EVENT_PROPERTY = 0, PW_METADATA_METHOD_SET_PROPERTY = 1, PW_METADATA_METHOD_CLEAR = 2
export const PW_CLIENT_NODE_EVENT_TRANSPORT = 0, PW_CLIENT_NODE_EVENT_SET_PARAM = 1, PW_CLIENT_NODE_EVENT_SET_IO = 2
export const PW_CLIENT_NODE_EVENT_ADD_PORT = 5, PW_CLIENT_NODE_EVENT_PORT_USE_BUFFERS = 8
export const PW_CLIENT_NODE_EVENT_PORT_SET_IO = 9, PW_CLIENT_NODE_EVENT_SET_ACTIVATION = 10
export const PW_CLIENT_NODE_METHOD_GET_NODE = 1, PW_CLIENT_NODE_METHOD_UPDATE = 2
export const PW_CLIENT_NODE_METHOD_PORT_UPDATE = 3, PW_CLIENT_NODE_METHOD_SET_ACTIVE = 4
export const PW_CLIENT_NODE_METHOD_EVENT = 5, PW_CLIENT_NODE_METHOD_PORT_BUFFERS = 6
export const PW_CLIENT_NODE_UPDATE_PARAMS = 1 << 0, PW_CLIENT_NODE_UPDATE_INFO = 1 << 1
export const PW_NODE_CHANGE_MASK_STATE = 1 << 2
export const PW_NODE_CHANGE_MASK_PROPS = 1 << 3, PW_NODE_CHANGE_MASK_PARAMS = 1 << 4
export const PW_NODE_CHANGE_MASK_ALL = 0x1f, PW_PORT_CHANGE_MASK_ALL = 0x3
export const PW_LINK_CHANGE_MASK_ALL = 0x7
export const PW_CORE_CHANGE_MASK_ALL = 0x1, PW_CLIENT_CHANGE_MASK_PROPS = 0x1, PW_CLIENT_CHANGE_MASK_ALL = 0x1
export const PW_MODULE_CHANGE_MASK_PROPS = 0x1, PW_MODULE_CHANGE_MASK_ALL = 0x1
export const PW_FACTORY_CHANGE_MASK_PROPS = 0x1, PW_FACTORY_CHANGE_MASK_ALL = 0x1
export const PW_NODE_STATE_SUSPENDED = 1, PW_NODE_STATE_IDLE = 2, PW_NODE_STATE_RUNNING = 3, PW_LINK_STATE_INIT = 0
export const PW_LINK_STATE_NEGOTIATING = 1, PW_LINK_STATE_ALLOCATING = 2, PW_LINK_STATE_PAUSED = 3
export const PW_LINK_STATE_ACTIVE = 4, PW_KEY_OBJECT_REGISTER = 'object.register', PW_KEY_CLIENT_API = 'client.api'
export const PW_KEY_FACTORY_USAGE = 'factory.usage'
export const PW_KEY_NODE_NAME = 'node.name', PW_KEY_NODE_NICK = 'node.nick'
export const PW_KEY_NODE_DESCRIPTION = 'node.description', PW_KEY_NODE_ID = 'node.id'
export const PW_KEY_NODE_AUTOCONNECT = 'node.autoconnect', PW_KEY_NODE_TARGET = 'node.target'
export const PW_KEY_TARGET_OBJECT = 'target.object', PW_KEY_NODE_DRIVER = 'node.driver'
export const PW_KEY_PORT_ID = 'port.id'
export const PW_KEY_MEDIA_CLASS = 'media.class'
export const PW_KEY_AUDIO_RATE = 'audio.rate', PW_KEY_AUDIO_CHANNELS = 'audio.channels'
export const PW_KEY_AUDIO_FORMAT = 'audio.format', PW_KEY_PRIORITY_SESSION = 'priority.session'
export const PW_KEY_LINK_OUTPUT_NODE = 'link.output.node'
export const PW_KEY_LINK_OUTPUT_PORT = 'link.output.port', PW_KEY_LINK_INPUT_NODE = 'link.input.node'
export const PW_KEY_LINK_INPUT_PORT = 'link.input.port', PW_KEY_LINK_FEEDBACK = 'link.feedback'
export const PW_KEY_SEC_GID = 'pipewire.sec.gid'
export const PW_METADATA_DEFAULT_KEYS = Object.freeze({
  sink: 'default.audio.sink',
  source: 'default.audio.source',
  configuredSink: 'default.configured.audio.sink',
  configuredSource: 'default.configured.audio.source',
})
export const AUDIO_FORMAT_NAMES = Object.freeze({
  [SPA_AUDIO_FORMAT_S16_LE]: 'S16LE',
  [SPA_AUDIO_FORMAT_S16_BE]: 'S16BE',
  [SPA_AUDIO_FORMAT_S24_32_LE]: 'S24_32LE',
  [SPA_AUDIO_FORMAT_S32_LE]: 'S32LE',
  [SPA_AUDIO_FORMAT_S32_BE]: 'S32BE',
  [SPA_AUDIO_FORMAT_S24_LE]: 'S24LE',
  [SPA_AUDIO_FORMAT_F32_LE]: 'F32LE',
  [SPA_AUDIO_FORMAT_F32_BE]: 'F32BE',
})
export const CHANNEL_NAMES = Object.freeze({
  [SPA_AUDIO_CHANNEL_MONO]: 'MONO',
  [SPA_AUDIO_CHANNEL_FL]: 'FL',
  [SPA_AUDIO_CHANNEL_FR]: 'FR',
  [SPA_AUDIO_CHANNEL_FC]: 'FC',
  [SPA_AUDIO_CHANNEL_LFE]: 'LFE',
  [SPA_AUDIO_CHANNEL_SL]: 'SL',
  [SPA_AUDIO_CHANNEL_SR]: 'SR',
  [SPA_AUDIO_CHANNEL_RC]: 'RC',
  [SPA_AUDIO_CHANNEL_RL]: 'RL',
  [SPA_AUDIO_CHANNEL_RR]: 'RR',
})

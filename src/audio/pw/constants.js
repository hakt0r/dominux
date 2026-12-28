// constants — PipeWire native wire values and SPA type encodings (pure).

export const SPA_ID_INVALID = 0xffffffff
export const SPA_DICT_NONE = SPA_ID_INVALID

export const SPA_TYPE_None = 1
export const SPA_TYPE_Bool = 2
export const SPA_TYPE_Id = 3
export const SPA_TYPE_Int = 4
export const SPA_TYPE_Long = 5
export const SPA_TYPE_Float = 6
export const SPA_TYPE_Double = 7
export const SPA_TYPE_String = 8
export const SPA_TYPE_Bytes = 9
export const SPA_TYPE_Rectangle = 10
export const SPA_TYPE_Fraction = 11
export const SPA_TYPE_Bitmap = 12
export const SPA_TYPE_Array = 13
export const SPA_TYPE_Struct = 14
export const SPA_TYPE_Object = 15
export const SPA_TYPE_Sequence = 16
export const SPA_TYPE_Pointer = 17
export const SPA_TYPE_Fd = 18
export const SPA_TYPE_Choice = 19
export const SPA_TYPE_Pod = 20

export const SPA_TYPE_EVENT_Node = 0x20002
export const SPA_TYPE_COMMAND_Node = 0x30002

export const SPA_TYPE_OBJECT_PropInfo = 0x40001
export const SPA_TYPE_OBJECT_Props = 0x40002
export const SPA_TYPE_OBJECT_Format = 0x40003
export const SPA_TYPE_OBJECT_ParamBuffers = 0x40004
export const SPA_TYPE_OBJECT_ParamMeta = 0x40005
export const SPA_TYPE_OBJECT_ParamIO = 0x40006
export const SPA_TYPE_OBJECT_ParamProfile = 0x40007
export const SPA_TYPE_OBJECT_ParamPortConfig = 0x40008
export const SPA_TYPE_OBJECT_ParamRoute = 0x40009
export const SPA_TYPE_OBJECT_Profiler = 0x4000a
export const SPA_TYPE_OBJECT_ParamLatency = 0x4000b
export const SPA_TYPE_OBJECT_ParamProcessLatency = 0x4000c
export const SPA_TYPE_OBJECT_ParamTag = 0x4000d
export const SPA_TYPE_OBJECT_PeerParam = 0x4000e
export const SPA_TYPE_OBJECT_ParamDict = 0x4000f

export const SPA_CHOICE_None = 0
export const SPA_CHOICE_Range = 1
export const SPA_CHOICE_Step = 2
export const SPA_CHOICE_Enum = 3
export const SPA_CHOICE_Flags = 4

export const SPA_POD_PROP_FLAG_READONLY = 1 << 0
export const SPA_POD_PROP_FLAG_HARDWARE = 1 << 1
export const SPA_POD_PROP_FLAG_HINT_DICT = 1 << 2
export const SPA_POD_PROP_FLAG_MANDATORY = 1 << 3
export const SPA_POD_PROP_FLAG_DONT_FIXATE = 1 << 4
export const SPA_POD_PROP_FLAG_DROP = 1 << 5

export const SPA_PARAM_Invalid = 0
export const SPA_PARAM_PropInfo = 1
export const SPA_PARAM_Props = 2
export const SPA_PARAM_EnumFormat = 3
export const SPA_PARAM_Format = 4
export const SPA_PARAM_Buffers = 5
export const SPA_PARAM_Meta = 6
export const SPA_PARAM_IO = 7
export const SPA_PARAM_EnumProfile = 8
export const SPA_PARAM_Profile = 9
export const SPA_PARAM_Latency = 15
export const SPA_PARAM_ProcessLatency = 16
export const SPA_PARAM_Tag = 17

export const SPA_PARAM_INFO_SERIAL = 1 << 0
export const SPA_PARAM_INFO_READ = 1 << 1
export const SPA_PARAM_INFO_WRITE = 1 << 2
export const SPA_PARAM_INFO_READWRITE = SPA_PARAM_INFO_READ | SPA_PARAM_INFO_WRITE

export const SPA_MEDIA_TYPE_audio = 1
export const SPA_MEDIA_SUBTYPE_raw = 1

export const SPA_FORMAT_mediaType = 1
export const SPA_FORMAT_mediaSubtype = 2
export const SPA_FORMAT_AUDIO_format = 0x10001
export const SPA_FORMAT_AUDIO_flags = 0x10002
export const SPA_FORMAT_AUDIO_rate = 0x10003
export const SPA_FORMAT_AUDIO_channels = 0x10004
export const SPA_FORMAT_AUDIO_position = 0x10005

export const SPA_AUDIO_FORMAT_UNKNOWN = 0
export const SPA_AUDIO_FORMAT_S16_LE = 0x103
export const SPA_AUDIO_FORMAT_S16_BE = 0x104
export const SPA_AUDIO_FORMAT_S24_32_LE = 0x107
export const SPA_AUDIO_FORMAT_S24_32_BE = 0x108
export const SPA_AUDIO_FORMAT_S32_LE = 0x10b
export const SPA_AUDIO_FORMAT_S32_BE = 0x10c
export const SPA_AUDIO_FORMAT_S24_LE = 0x10f
export const SPA_AUDIO_FORMAT_F32_LE = 0x11b
export const SPA_AUDIO_FORMAT_F32_BE = 0x11c
export const SPA_AUDIO_FORMAT_F32 = SPA_AUDIO_FORMAT_F32_LE
export const SPA_AUDIO_FORMAT_S16 = SPA_AUDIO_FORMAT_S16_LE
export const SPA_AUDIO_FORMAT_S32 = SPA_AUDIO_FORMAT_S32_LE
export const SPA_AUDIO_FORMAT_F32P = 0x206
export const SPA_AUDIO_FORMAT_S16P = 0x202
export const SPA_AUDIO_FORMAT_S32P = 0x204

export const SPA_AUDIO_CHANNEL_UNKNOWN = 0
export const SPA_AUDIO_CHANNEL_NA = 1
export const SPA_AUDIO_CHANNEL_MONO = 2
export const SPA_AUDIO_CHANNEL_FL = 3
export const SPA_AUDIO_CHANNEL_FR = 4
export const SPA_AUDIO_CHANNEL_FC = 5
export const SPA_AUDIO_CHANNEL_LFE = 6
export const SPA_AUDIO_CHANNEL_SL = 7
export const SPA_AUDIO_CHANNEL_SR = 8
export const SPA_AUDIO_CHANNEL_RC = 11
export const SPA_AUDIO_CHANNEL_RL = 12
export const SPA_AUDIO_CHANNEL_RR = 13
export const SPA_AUDIO_CHANNEL_AUX0 = 0x1000

export const SPA_PROP_unknown = 1
export const SPA_PROP_volume = 0x10003
export const SPA_PROP_mute = 0x10004
export const SPA_PROP_channelVolumes = 0x10008
export const SPA_PROP_channelMap = 0x1000b
export const SPA_PROP_monitorMute = 0x1000c
export const SPA_PROP_monitorVolumes = 0x1000d
export const SPA_PROP_softMute = 0x1000f
export const SPA_PROP_softVolumes = 0x10010

export const SPA_PROP_INFO_id = 1
export const SPA_PROP_INFO_name = 2
export const SPA_PROP_INFO_type = 3
export const SPA_PROP_INFO_labels = 4
export const SPA_PROP_INFO_container = 5
export const SPA_PROP_INFO_params = 6
export const SPA_PROP_INFO_description = 7

export const SPA_PARAM_BUFFERS_buffers = 1
export const SPA_PARAM_BUFFERS_blocks = 2
export const SPA_PARAM_BUFFERS_size = 3
export const SPA_PARAM_BUFFERS_stride = 4
export const SPA_PARAM_BUFFERS_align = 5
export const SPA_PARAM_BUFFERS_dataType = 6
export const SPA_PARAM_BUFFERS_metaType = 7

export const SPA_PARAM_META_type = 1
export const SPA_PARAM_META_size = 2
export const SPA_PARAM_META_features = 3

export const SPA_PARAM_IO_id = 1
export const SPA_PARAM_IO_size = 2

export const SPA_META_Invalid = 0
export const SPA_META_Header = 1
export const SPA_META_Busy = 7

export const SPA_IO_Invalid = 0
export const SPA_IO_Buffers = 1
export const SPA_IO_Range = 2
export const SPA_IO_Clock = 3
export const SPA_IO_Latency = 4
export const SPA_IO_Control = 5
export const SPA_IO_Notify = 6
export const SPA_IO_Position = 7
export const SPA_IO_RateMatch = 8
export const SPA_IO_Memory = 9
export const SPA_IO_AsyncBuffers = 10

export const SPA_DATA_Invalid = 0
export const SPA_DATA_MemPtr = 1
export const SPA_DATA_MemFd = 2
export const SPA_DATA_DmaBuf = 3
export const SPA_DATA_MemId = 4
export const SPA_DATA_SyncObj = 5

export const SPA_DATA_FLAG_NONE = 0
export const SPA_DATA_FLAG_READABLE = 1 << 0
export const SPA_DATA_FLAG_WRITABLE = 1 << 1
export const SPA_DATA_FLAG_DYNAMIC = 1 << 2
export const SPA_DATA_FLAG_MAPPABLE = 1 << 3
export const SPA_DATA_FLAG_READWRITE = SPA_DATA_FLAG_READABLE | SPA_DATA_FLAG_WRITABLE

export const SPA_STATUS_OK = 0
export const SPA_STATUS_NEED_DATA = 1 << 0
export const SPA_STATUS_HAVE_DATA = 1 << 1
export const SPA_STATUS_STOPPED = 1 << 2
export const SPA_STATUS_DRAINED = 1 << 3

export const SPA_DIRECTION_INPUT = 0
export const SPA_DIRECTION_OUTPUT = 1

export const SPA_NODE_CHANGE_MASK_FLAGS = 1 << 0
export const SPA_NODE_CHANGE_MASK_PROPS = 1 << 1
export const SPA_NODE_CHANGE_MASK_PARAMS = 1 << 2
export const SPA_NODE_FLAG_RT = 1 << 0
export const SPA_NODE_FLAG_ASYNC = 1 << 6

export const SPA_PORT_CHANGE_MASK_FLAGS = 1 << 0
export const SPA_PORT_CHANGE_MASK_RATE = 1 << 1
export const SPA_PORT_CHANGE_MASK_PROPS = 1 << 2
export const SPA_PORT_CHANGE_MASK_PARAMS = 1 << 3
export const SPA_PORT_FLAG_CAN_ALLOC_BUFFERS = 1 << 2
export const SPA_PORT_FLAG_LIVE = 1 << 5

export const SPA_NODE_COMMAND_Suspend = 0
export const SPA_NODE_COMMAND_Pause = 1
export const SPA_NODE_COMMAND_Start = 2
export const SPA_NODE_COMMAND_Enable = 3
export const SPA_NODE_COMMAND_Disable = 4
export const SPA_NODE_COMMAND_Flush = 5
export const SPA_NODE_COMMAND_Drain = 6
export const SPA_NODE_COMMAND_RequestProcess = 10

export const PW_MEMBLOCK_FLAG_READABLE = 1 << 0
export const PW_MEMBLOCK_FLAG_WRITABLE = 1 << 1
export const PW_MEMBLOCK_FLAG_READWRITE = PW_MEMBLOCK_FLAG_READABLE | PW_MEMBLOCK_FLAG_WRITABLE

export const PW_PERM_R = 0o400
export const PW_PERM_W = 0o200
export const PW_PERM_X = 0o100
export const PW_PERM_M = 0o010
export const PW_PERM_L = 0o020
export const PW_PERM_ALL = PW_PERM_R | PW_PERM_W | PW_PERM_X | PW_PERM_M
export const PW_NODE_PERM_MASK = PW_PERM_R | PW_PERM_W | PW_PERM_X | PW_PERM_M | PW_PERM_L
export const PW_PORT_PERM_MASK = PW_PERM_R | PW_PERM_X | PW_PERM_M

export const PW_ID_CORE = 0
export const PW_ID_CLIENT = 1
export const PW_ID_ANY = 0xffffffff

export const PW_TYPE_INTERFACE_Core = 'PipeWire:Interface:Core'
export const PW_TYPE_INTERFACE_Registry = 'PipeWire:Interface:Registry'
export const PW_TYPE_INTERFACE_Module = 'PipeWire:Interface:Module'
export const PW_TYPE_INTERFACE_Factory = 'PipeWire:Interface:Factory'
export const PW_TYPE_INTERFACE_Client = 'PipeWire:Interface:Client'
export const PW_TYPE_INTERFACE_Device = 'PipeWire:Interface:Device'
export const PW_TYPE_INTERFACE_Node = 'PipeWire:Interface:Node'
export const PW_TYPE_INTERFACE_Port = 'PipeWire:Interface:Port'
export const PW_TYPE_INTERFACE_Link = 'PipeWire:Interface:Link'
export const PW_TYPE_INTERFACE_Metadata = 'PipeWire:Interface:Metadata'
export const PW_TYPE_INTERFACE_ClientNode = 'PipeWire:Interface:ClientNode'

export const PW_VERSION_CORE = 4
export const PW_VERSION_CLIENT = 3
export const PW_VERSION_REGISTRY = 3
export const PW_VERSION_FACTORY = 3
export const PW_VERSION_MODULE = 3
export const PW_VERSION_DEVICE = 3
export const PW_VERSION_NODE = 3
export const PW_VERSION_PORT = 3
export const PW_VERSION_LINK = 3
export const PW_VERSION_METADATA = 3
export const PW_VERSION_CLIENT_NODE = 6

export const PW_CORE_EVENT_INFO = 0
export const PW_CORE_EVENT_DONE = 1
export const PW_CORE_EVENT_PING = 2
export const PW_CORE_EVENT_ERROR = 3
export const PW_CORE_EVENT_REMOVE_ID = 4
export const PW_CORE_EVENT_BOUND_ID = 5
export const PW_CORE_EVENT_ADD_MEM = 6
export const PW_CORE_EVENT_REMOVE_MEM = 7
export const PW_CORE_EVENT_BOUND_PROPS = 8

export const PW_CORE_METHOD_ADD_LISTENER = 0
export const PW_CORE_METHOD_HELLO = 1
export const PW_CORE_METHOD_SYNC = 2
export const PW_CORE_METHOD_PONG = 3
export const PW_CORE_METHOD_ERROR = 4
export const PW_CORE_METHOD_GET_REGISTRY = 5
export const PW_CORE_METHOD_CREATE_OBJECT = 6
export const PW_CORE_METHOD_DESTROY = 7

export const PW_REGISTRY_EVENT_GLOBAL = 0
export const PW_REGISTRY_EVENT_GLOBAL_REMOVE = 1
export const PW_REGISTRY_METHOD_ADD_LISTENER = 0
export const PW_REGISTRY_METHOD_BIND = 1
export const PW_REGISTRY_METHOD_DESTROY = 2

export const PW_CLIENT_EVENT_INFO = 0
export const PW_CLIENT_EVENT_PERMISSIONS = 1
export const PW_CLIENT_METHOD_ADD_LISTENER = 0
export const PW_CLIENT_METHOD_ERROR = 1
export const PW_CLIENT_METHOD_UPDATE_PROPERTIES = 2
export const PW_CLIENT_METHOD_GET_PERMISSIONS = 3
export const PW_CLIENT_METHOD_UPDATE_PERMISSIONS = 4

export const PW_MODULE_EVENT_INFO = 0
export const PW_FACTORY_EVENT_INFO = 0
export const PW_DEVICE_EVENT_INFO = 0
export const PW_DEVICE_EVENT_PARAM = 1
export const PW_DEVICE_METHOD_SUBSCRIBE_PARAMS = 1
export const PW_DEVICE_METHOD_ENUM_PARAMS = 2
export const PW_DEVICE_METHOD_SET_PARAM = 3

export const PW_NODE_EVENT_INFO = 0
export const PW_NODE_EVENT_PARAM = 1
export const PW_NODE_METHOD_ADD_LISTENER = 0
export const PW_NODE_METHOD_SUBSCRIBE_PARAMS = 1
export const PW_NODE_METHOD_ENUM_PARAMS = 2
export const PW_NODE_METHOD_SET_PARAM = 3
export const PW_NODE_METHOD_SEND_COMMAND = 4

export const PW_PORT_EVENT_INFO = 0
export const PW_PORT_EVENT_PARAM = 1
export const PW_PORT_METHOD_ADD_LISTENER = 0
export const PW_PORT_METHOD_SUBSCRIBE_PARAMS = 1
export const PW_PORT_METHOD_ENUM_PARAMS = 2

export const PW_LINK_EVENT_INFO = 0
export const PW_LINK_METHOD_ADD_LISTENER = 0

export const PW_METADATA_EVENT_PROPERTY = 0
export const PW_METADATA_METHOD_ADD_LISTENER = 0
export const PW_METADATA_METHOD_SET_PROPERTY = 1
export const PW_METADATA_METHOD_CLEAR = 2

export const PW_CLIENT_NODE_EVENT_TRANSPORT = 0
export const PW_CLIENT_NODE_EVENT_SET_PARAM = 1
export const PW_CLIENT_NODE_EVENT_SET_IO = 2
export const PW_CLIENT_NODE_EVENT_EVENT = 3
export const PW_CLIENT_NODE_EVENT_COMMAND = 4
export const PW_CLIENT_NODE_EVENT_ADD_PORT = 5
export const PW_CLIENT_NODE_EVENT_REMOVE_PORT = 6
export const PW_CLIENT_NODE_EVENT_PORT_SET_PARAM = 7
export const PW_CLIENT_NODE_EVENT_PORT_USE_BUFFERS = 8
export const PW_CLIENT_NODE_EVENT_PORT_SET_IO = 9
export const PW_CLIENT_NODE_EVENT_SET_ACTIVATION = 10
export const PW_CLIENT_NODE_EVENT_PORT_SET_MIX_INFO = 11

export const PW_CLIENT_NODE_METHOD_ADD_LISTENER = 0
export const PW_CLIENT_NODE_METHOD_GET_NODE = 1
export const PW_CLIENT_NODE_METHOD_UPDATE = 2
export const PW_CLIENT_NODE_METHOD_PORT_UPDATE = 3
export const PW_CLIENT_NODE_METHOD_SET_ACTIVE = 4
export const PW_CLIENT_NODE_METHOD_EVENT = 5
export const PW_CLIENT_NODE_METHOD_PORT_BUFFERS = 6

export const PW_CLIENT_NODE_UPDATE_PARAMS = 1 << 0
export const PW_CLIENT_NODE_UPDATE_INFO = 1 << 1
export const PW_CLIENT_NODE_PORT_UPDATE_PARAMS = 1 << 0
export const PW_CLIENT_NODE_PORT_UPDATE_INFO = 1 << 1

export const PW_NODE_CHANGE_MASK_INPUT_PORTS = 1 << 0
export const PW_NODE_CHANGE_MASK_OUTPUT_PORTS = 1 << 1
export const PW_NODE_CHANGE_MASK_STATE = 1 << 2
export const PW_NODE_CHANGE_MASK_PROPS = 1 << 3
export const PW_NODE_CHANGE_MASK_PARAMS = 1 << 4
export const PW_NODE_CHANGE_MASK_ALL = 0x1f
export const PW_PORT_CHANGE_MASK_PROPS = 1 << 0
export const PW_PORT_CHANGE_MASK_PARAMS = 1 << 1
export const PW_PORT_CHANGE_MASK_ALL = 0x3
export const PW_LINK_CHANGE_MASK_STATE = 1 << 0
export const PW_LINK_CHANGE_MASK_FORMAT = 1 << 1
export const PW_LINK_CHANGE_MASK_PROPS = 1 << 2
export const PW_LINK_CHANGE_MASK_ALL = 0x7
export const PW_CORE_CHANGE_MASK_PROPS = 1 << 0
export const PW_CORE_CHANGE_MASK_ALL = 0x1
export const PW_CLIENT_CHANGE_MASK_PROPS = 1 << 0
export const PW_CLIENT_CHANGE_MASK_ALL = 0x1
export const PW_MODULE_CHANGE_MASK_PROPS = 1 << 0
export const PW_MODULE_CHANGE_MASK_ALL = 0x1
export const PW_FACTORY_CHANGE_MASK_PROPS = 1 << 0
export const PW_FACTORY_CHANGE_MASK_ALL = 0x1
export const PW_DEVICE_CHANGE_MASK_PROPS = 1 << 0
export const PW_DEVICE_CHANGE_MASK_PARAMS = 1 << 1
export const PW_DEVICE_CHANGE_MASK_ALL = 0x3

export const PW_NODE_STATE_ERROR = -1
export const PW_NODE_STATE_CREATING = 0
export const PW_NODE_STATE_SUSPENDED = 1
export const PW_NODE_STATE_IDLE = 2
export const PW_NODE_STATE_RUNNING = 3

export const PW_LINK_STATE_ERROR = -2
export const PW_LINK_STATE_UNLINKED = -1
export const PW_LINK_STATE_INIT = 0
export const PW_LINK_STATE_NEGOTIATING = 1
export const PW_LINK_STATE_ALLOCATING = 2
export const PW_LINK_STATE_PAUSED = 3
export const PW_LINK_STATE_ACTIVE = 4

export const PW_KEY_OBJECT_PATH = 'object.path'
export const PW_KEY_OBJECT_ID = 'object.id'
export const PW_KEY_OBJECT_SERIAL = 'object.serial'
export const PW_KEY_OBJECT_LINGER = 'object.linger'
export const PW_KEY_OBJECT_REGISTER = 'object.register'
export const PW_KEY_CLIENT_ID = 'client.id'
export const PW_KEY_CLIENT_NAME = 'client.name'
export const PW_KEY_CLIENT_API = 'client.api'
export const PW_KEY_MODULE_ID = 'module.id'
export const PW_KEY_MODULE_NAME = 'module.name'
export const PW_KEY_MODULE_DESCRIPTION = 'module.description'
export const PW_KEY_MODULE_AUTHOR = 'module.author'
export const PW_KEY_MODULE_VERSION = 'module.version'
export const PW_KEY_FACTORY_ID = 'factory.id'
export const PW_KEY_FACTORY_NAME = 'factory.name'
export const PW_KEY_FACTORY_USAGE = 'factory.usage'
export const PW_KEY_FACTORY_TYPE_NAME = 'factory.type.name'
export const PW_KEY_FACTORY_TYPE_VERSION = 'factory.type.version'
export const PW_KEY_APP_NAME = 'application.name'
export const PW_KEY_APP_PROCESS_ID = 'application.process.id'
export const PW_KEY_NODE_NAME = 'node.name'
export const PW_KEY_NODE_NICK = 'node.nick'
export const PW_KEY_NODE_DESCRIPTION = 'node.description'
export const PW_KEY_NODE_ID = 'node.id'
export const PW_KEY_NODE_AUTOCONNECT = 'node.autoconnect'
export const PW_KEY_NODE_TARGET = 'node.target'
export const PW_KEY_TARGET_OBJECT = 'target.object'
export const PW_KEY_NODE_DRIVER = 'node.driver'
export const PW_KEY_NODE_VIRTUAL = 'node.virtual'
export const PW_KEY_NODE_STREAM = 'node.stream'
export const PW_KEY_NODE_ALWAYS_PROCESS = 'node.always-process'
export const PW_KEY_NODE_PAUSE_ON_IDLE = 'node.pause-on-idle'
export const PW_KEY_NODE_SUPPORTS_LAZY = 'node.supports-lazy'
export const PW_KEY_NODE_SUPPORTS_REQUEST = 'node.supports-request'
export const PW_KEY_NODE_LATENCY = 'node.latency'
export const PW_KEY_NODE_RATE = 'node.rate'
export const PW_KEY_PORT_ID = 'port.id'
export const PW_KEY_PORT_NAME = 'port.name'
export const PW_KEY_PORT_DIRECTION = 'port.direction'
export const PW_KEY_PORT_ALIAS = 'port.alias'
export const PW_KEY_PORT_MONITOR = 'port.monitor'
export const PW_KEY_PORT_GROUP = 'port.group'
export const PW_KEY_MEDIA_CLASS = 'media.class'
export const PW_KEY_MEDIA_TYPE = 'media.type'
export const PW_KEY_MEDIA_CATEGORY = 'media.category'
export const PW_KEY_MEDIA_ROLE = 'media.role'
export const PW_KEY_MEDIA_NAME = 'media.name'
export const PW_KEY_AUDIO_CHANNEL = 'audio.channel'
export const PW_KEY_AUDIO_RATE = 'audio.rate'
export const PW_KEY_AUDIO_CHANNELS = 'audio.channels'
export const PW_KEY_AUDIO_FORMAT = 'audio.format'
export const PW_KEY_PRIORITY_SESSION = 'priority.session'
export const PW_KEY_PRIORITY_DRIVER = 'priority.driver'
export const PW_KEY_LINK_ID = 'link.id'
export const PW_KEY_LINK_OUTPUT_NODE = 'link.output.node'
export const PW_KEY_LINK_OUTPUT_PORT = 'link.output.port'
export const PW_KEY_LINK_INPUT_NODE = 'link.input.node'
export const PW_KEY_LINK_INPUT_PORT = 'link.input.port'
export const PW_KEY_LINK_PASSIVE = 'link.passive'
export const PW_KEY_LINK_FEEDBACK = 'link.feedback'
export const PW_KEY_CORE_NAME = 'core.name'
export const PW_KEY_CORE_VERSION = 'core.version'
export const PW_KEY_CORE_DAEMON = 'core.daemon'
export const PW_KEY_PROTOCOL = 'pipewire.protocol'
export const PW_KEY_SEC_PID = 'pipewire.sec.pid'
export const PW_KEY_SEC_UID = 'pipewire.sec.uid'
export const PW_KEY_SEC_GID = 'pipewire.sec.gid'
export const PW_KEY_METADATA_NAME = 'metadata.name'
export const PW_KEY_METADATA_VALUES = 'metadata.values'

export const PW_KEY_NODE_DONT_RECONNECT = 'node.dont-reconnect'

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

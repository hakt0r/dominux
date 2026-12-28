const A2DP_SOURCE = '0000110a-0000-1000-8000-00805f9b34fb'
const A2DP_SINK = '0000110b-0000-1000-8000-00805f9b34fb'

const normalize_uuid = (value) => String(value ?? '').trim().toLowerCase()

export const role_for_endpoint_uuid = (uuid) => {
  const normalized = normalize_uuid(uuid)
  if (normalized === A2DP_SOURCE) return 'source'
  if (normalized === A2DP_SINK) return 'sink'
  return null
}

export const resolve_audio = (sound) => {
  if (sound === null || sound === undefined) return null
  if (typeof sound === 'object' && sound.bt_audio !== undefined && sound.bt_audio !== null) {
    return sound.bt_audio
  }
  return sound
}

export const resolve_sound_bridge = (sound) => {
  const audio = resolve_audio(sound)
  if (audio === null || typeof audio !== 'object') return null
  const bridge = audio.sound_bridge
  return bridge !== null && typeof bridge === 'object' ? bridge : audio
}

export const endpoint_handlers_for = (sound, role) => {
  const audio = resolve_audio(sound)
  if (audio !== null && typeof audio.endpoint_handlers === 'function') {
    return audio.endpoint_handlers(role)
  }
  if (sound !== null && sound !== undefined && typeof sound.endpoint_handlers === 'function') {
    return sound.endpoint_handlers(role)
  }
  return null
}

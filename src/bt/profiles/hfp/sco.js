import { DXBT } from '../../../backend/bt.js'
import {
  create_sound_endpoint, release_sound_endpoint,
} from '../a2dp/sound.js'
import { HFP_CODEC, HFP_DEFERRED, HFP_SAMPLE_RATE } from './constants.js'

const the_error = (error) => error
const noop = () => {}

const ok_or_error = (result, what) => {
  if (result instanceof Error) return result
  const value = typeof result === 'bigint' ? Number(result) : result
  if (typeof value === 'number' && value < 0) {
    const error = new Error(`hfp: ${what} failed (${value})`)
    error.code = value
    return error
  }
  return null
}

const deferred = (what) => {
  const error = new Error(`hfp: ${what} is deferred`)
  error.code = DXBT.UNSUPPORTED
  error.name = 'Deferred'
  return error
}

const close_fd = (native, fd) =>
  Promise.resolve().then(() => native.close(fd)).then((result) => ok_or_error(result, 'close'), the_error)

export const create_msbc_codec = () => deferred('mSBC codec')

export const create_hfp_audio = async ({
  native = null,
  sound = null,
  address,
  codec = HFP_CODEC.CVSD,
  ringBytes = 4096,
  ringFd = null,
  security_level = DXBT.SECURITY_MEDIUM,
} = {}) => {
  if (HFP_DEFERRED.msbc && Number(codec) === HFP_CODEC.MSBC) return deferred('mSBC codec')
  const rate = HFP_SAMPLE_RATE[Number(codec)]
  if (rate === undefined) return new Error(`hfp: unsupported codec ${codec}`)
  if (native === null || native === undefined) return new Error('hfp: native Bluetooth library missing')
  const opened = await Promise.resolve().then(() => native.sock_open(DXBT.PROTO.SCO)).catch(the_error)
  if (opened instanceof Error) return opened
  const fd = Number(opened)
  if (!Number.isInteger(fd) || fd < 0) return new Error('hfp: invalid SCO fd')
  const secured = await Promise.resolve()
    .then(() => native.set_security(fd, security_level))
    .then((result) => ok_or_error(result, 'set security'))
    .catch(the_error)
  if (secured instanceof Error) {
    await close_fd(native, fd)
    return secured
  }
  const connected = await Promise.resolve()
    .then(() => native.sco_connect(fd, String(address)))
    .then((result) => ok_or_error(result, 'sco connect'))
    .catch(the_error)
  if (connected instanceof Error) {
    await close_fd(native, fd)
    return connected
  }
  const contract = {
    sound,
    rate,
    channels: 1,
    ringBytes,
    ringFd,
    device: address,
    properties: {
      'bluetooth.transport': 'hfp',
      'bluetooth.codec': Number(codec) === HFP_CODEC.CVSD ? 'CVSD' : 'mSBC',
      'bluetooth.device': String(address ?? '').toUpperCase(),
    },
  }
  const playback = await create_sound_endpoint({
    ...contract, role: 'source', direction: 'playback', mediaClass: 'Audio/Sink',
    nodeName: `bluez_sink.hfp.${String(address).toLowerCase().replace(/:/g, '_')}`,
  })
  if (playback instanceof Error) {
    await close_fd(native, fd)
    return playback
  }
  const capture = await create_sound_endpoint({
    ...contract, role: 'sink', direction: 'capture', mediaClass: 'Audio/Source',
    nodeName: `bluez_source.hfp.${String(address).toLowerCase().replace(/:/g, '_')}`,
  })
  if (capture instanceof Error) {
    await release_sound_endpoint(playback)
    await close_fd(native, fd)
    return capture
  }
  let closed = false
  const close = async () => {
    if (closed) return null
    closed = true
    await release_sound_endpoint(capture).catch(noop)
    await release_sound_endpoint(playback).catch(noop)
    const result = await close_fd(native, fd)
    return result instanceof Error ? result : null
  }
  return {
    address: String(address),
    codec: Number(codec),
    rate,
    channels: 1,
    fd,
    playback,
    capture,
    endpoints: { playback, capture },
    close,
    get closed() { return closed },
  }
}

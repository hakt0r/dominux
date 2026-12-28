// args — SPA struct-pod message argument helpers shared by PipeWire handlers.

import {
  PW_CORE_EVENT_ERROR,
  SPA_TYPE_None,
  SPA_TYPE_Struct,
} from './constants.js'
import { encode_core_error_event } from './info.js'
import { parse_pod, pod_bytes, pod_first_value, pod_get_dict } from './pod.js'

export const message_args = (payload) => {
  const pod = parse_pod(payload)
  if (pod instanceof Error) return pod
  if (pod.type === SPA_TYPE_None) return []
  if (pod.type !== SPA_TYPE_Struct) return new Error('pw: message payload is not a struct pod')
  return pod.children ?? []
}

export const arg_value = (pod, fallback = null) => {
  if (pod === null || pod === undefined) return fallback
  if (pod.type === SPA_TYPE_None) return null
  const value = pod_first_value(pod)
  return value === undefined ? fallback : value
}

export const arg_int = (pod, fallback = 0) => {
  const value = arg_value(pod, fallback)
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value)
  if (typeof value === 'bigint') return Number(value)
  return fallback
}

export const arg_string = (pod) => {
  const value = arg_value(pod, null)
  return typeof value === 'string' ? value : null
}

export const arg_bool = (pod, fallback = false) => {
  const value = arg_value(pod, fallback)
  return typeof value === 'boolean' ? value : value !== 0 && value !== null && value !== undefined
}

export const arg_dict = (pod) => {
  if (pod === null || pod === undefined || pod.type === SPA_TYPE_None) return {}
  return pod_get_dict(pod)
}

export const arg_bytes = (pod) => (pod === null || pod === undefined ? null : pod_bytes(pod))

export const send_core_error = (session, id, seq, error) => {
  const code = Number.isInteger(error?.code) ? error.code : -22
  const message = error instanceof Error ? error.message : String(error ?? 'pw: error')
  session.send(0, PW_CORE_EVENT_ERROR, encode_core_error_event(id, seq, code, message))
  return null
}

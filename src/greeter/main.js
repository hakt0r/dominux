import { env, stat } from 'rt:io'
import { display_path, read_display } from '../display.js'
import { load_greeter_assets } from './assets.js'
import { key_event } from './keys.js'
import { session_click } from './layout.js'
import { apply_key, begin_submit, create_model, cycle_session, finish_submit, SERVICE } from './model.js'
import { create_greeter_painter } from './paint.js'
import { action_result, protocol_line, unavailable_result } from './protocol.js'
import { load_sessions } from './sessions.js'
import { default_sleep, exists, open_surface, socket_of_display, wait_for_socket } from './surface.js'
import { load_users } from './users.js'
import { as_false, the_error, the_null } from '../async.js'
import { KEYRING_SECRET_ENV, write_secret } from '../../tools/session/keyring.js'
const load_auth = () => import('rt:auth').catch(the_null)
const available_of = (auth) => Promise.resolve().then(() => auth?.available?.()).catch(as_false)
const scale_of = async (value) => {
  if (value !== null && value !== undefined && String(value) !== '') {
    const number = Number(value)
    return Number.isFinite(number) && number > 0 ? number : 1
  }
  const { milli } = await read_display(display_path())
  return Math.max(0.5, Math.round(milli) / 1000)
}
const save_keyring_secret = async (password) => {
  const path = env(KEYRING_SECRET_ENV) ?? ''
  if (path === '' || typeof password !== 'string' || password === '') return null
  const saved = await write_secret(path, password)
  if (saved instanceof Error) console.error(`dominux greeter: keyring secret: ${saved.message}`)
  return saved
}
const verify_password = async ({ model, auth, draw }) => {
  const payload = begin_submit(model)
  if (payload === null) return null
  await draw()
  const password = payload.password
  const reply = await Promise.resolve().then(() =>
    auth.verify({ user: payload.user.name, password, service: SERVICE })
  ).catch(the_error)
  payload.password = ''
  if (reply?.ok === true) await save_keyring_secret(password)
  const outcome = finish_submit(model, reply)
  if (outcome.result !== null) return outcome.result
  await draw()
  return null
}
const click_delta = (layout, message) => {
  if (layout === null || Number(message.button ?? 1) !== 1) return 0
  return session_click(layout, Number(message.x) || 0, Number(message.y) || 0)
}
export const run_loop = async ({ surface, model, auth, draw, layout = null }) => {
  await draw()
  for (;;) {
    if (typeof surface.alive === 'function' && surface.alive() !== true) {
      throw new Error('the X server closed the connection')
    }
    const messages = await surface.pump()
    if (messages.length === 0) {
      if (typeof surface.wait !== 'function') throw new Error('the greeter surface cannot wait for X events')
      await surface.wait()
      continue
    }
    for (const message of messages) {
      if (message.type === 'expose') {
        await draw()
        continue
      }
      if (message.type === 'click') {
        const delta = click_delta(layout, message)
        if (delta !== 0 && cycle_session(model, delta)) await draw()
        continue
      }
      if (message.type !== 'key') continue
      const key = key_event(message)
      if (key === null) continue
      const outcome = apply_key(model, key)
      if (outcome.submit === true) {
        const action = await verify_password({ model, auth, draw })
        if (action !== null) return action
        continue
      }
      if (outcome.action !== null) return action_result(outcome.action.action)
      if (outcome.changed) await draw()
    }
  }
}
export const run_greeter = async ({
  display = ':0',
  auth = null,
  auth_file = null,
  scale = null,
  session = null,
  auth_of = load_auth,
  users_of = load_users,
  sessions_of = load_sessions,
  assets_of = load_greeter_assets,
  surface_of = open_surface,
  wait_of = wait_for_socket,
  stat_of = stat,
  output = (line) => console.log(line),
  log = (message) => console.error(message),
  sleep = default_sleep,
} = {}) => {
  const runtime = auth ?? await auth_of()
  if (await available_of(runtime) !== true) {
    output(protocol_line(unavailable_result()))
    return 2
  }
  const socket = socket_of_display(display)
  if (socket === null) {
    log(`dominux greeter: ${display} is not a local X display`)
    return 1
  }
  if (auth_file !== null && auth_file !== undefined && !await exists(auth_file, stat_of)) {
    log(`dominux greeter: X authority ${auth_file} is missing`)
  }
  if (!await wait_of(socket, { sleep })) {
    log(`dominux greeter: ${socket} did not appear`)
    return 1
  }
  const surface = await surface_of({ socket, display, auth_file }).catch(the_error)
  if (surface instanceof Error) {
    log(`dominux greeter: ${surface.message}`)
    return 1
  }
  if (await Promise.resolve().then(() => surface.grab?.()).catch(the_error) !== true) {
    log('dominux greeter: the keyboard could not be grabbed')
  }
  const assets = await assets_of().catch(the_error), users = await users_of().catch(the_error)
  const listed_users = users instanceof Error ? [] : users
  const listed_sessions = await sessions_of({ users: listed_users }).catch(the_error)
  const sessions = listed_sessions instanceof Error ? [] : listed_sessions
  const painter = create_greeter_painter({
    width: surface.width,
    height: surface.height,
    scale: await scale_of(scale),
    face: assets instanceof Error ? null : assets.face,
  })
  const model = create_model({ users: listed_users, sessions, session })
  const draw = async () => {
    if (await surface.present(painter.paint(model)) !== true) throw new Error('the X server rejected the greeter frame')
  }
  const result = await run_loop({ surface, model, auth: runtime, draw, layout: painter.layout }).catch(
    the_error,
  )
  if (result instanceof Error) {
    log(`dominux greeter: ${result.message}`)
    await surface.close().catch(the_error)
    return 1
  }
  const cleared = await Promise.resolve().then(() => surface.dismiss?.()).catch(the_error)
  if (cleared instanceof Error) log(`dominux greeter: ${cleared.message}`)
  await surface.close().catch(the_error)
  output(protocol_line(result))
  return 0
}

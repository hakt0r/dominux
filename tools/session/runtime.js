// runtime — one private runtime directory per session and display. A session
// that is killed must never hand its stale bus or sound socket to the next one.

export const session_runtime = (root, session, display) => `${root}/${session}-${display}`

export const session_socket = (runtime) => `${runtime}/i3/ipc-socket`

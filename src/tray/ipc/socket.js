// socket — the public client/server entry points for the framed control IPC.

export {
  POLL_READ,
  POLL_WRITE,
  connect_ipc,
  create_ipc_client,
} from './connection.js'
export { create_ipc_server, send_to_client } from './server.js'

# AGENTS.md — dominux

Inherits [`../../AGENTS.md`](../../AGENTS.md). These are the local additions.

## Shape

- `rt:x11/server/protocol/*` (jsrex) is pure functions over bytes. No server
  state, no I/O, no FFI. It must stay runnable under `jsrex test` with a plain
  `Uint8Array`.
- `rt:x11/server/{state,resources,windows,core/*}` (jsrex) owns the generic
  server state and core handlers. It reaches consumer rendering, input and
  cursor work only through `state.hooks`, supplied by dominux at state creation.
- `rt:x11/server/ext/*` (jsrex) owns every extension handler and its wire
  logic, including SYNC's counter model. It reaches the compositor, renderer,
  seat, shim and GPU only through `hooks.ext` and the render/present/cursor
  hook groups documented in `js/rt/x11/server/ext/README.md`.
- `src/ext/index.js` only re-exports the engine's `MODULES`; whether GLX and
  DRI3 are advertised is dominux policy and lives in `src/server/extensions.js`.
- `src/backend/*` is the only place that calls `rt:ffi` or the native shim.
- `src/server/*` holds dominux policy and adapters: the state factory, hooks,
  drawables, render ops, presentation, input devices, damage framing and scale.
  Functions take `(state, …)` first and return values or `null`. No module-level
  mutable state.

## Wire rules

- All integers are little-endian unless the client asked for big-endian in the
  setup. Never assume host order.
- A request header is 4 bytes; `length` counts the whole request in 4-byte
  units, including the header. A zero length means BIG-REQUESTS and the next
  4 bytes are the full length, also in 4-byte units including the header.
- Replies and events are 32 bytes before any payload; pad every one.
- Sequence numbers increment per *request*, not per reply.
- Resource IDs are `base | (n << shift)`. Ownership is `(id & ~mask) === base`.

## Errors

An X error is a value, not an exception:

```js
return bad_window(ctx, req, window)
```

Handlers return early on error. Do not throw across the dispatch boundary;
`dispatch` catches at the connection edge so one client cannot kill the server.

## Naming

- `opcode`, `minor`, `seq`, `resource`, `window`, `pixmap` — protocol nouns.
- `drawable`, `gc`, `pict`, `crtc`, `output`, `connector` — X nouns, unchanged.
- Backend handles end in `_fd`, `_ptr`, `_id`.
- Never abbreviate `request`/`response` to `req`/`res` outside a local scope
  where the type is obvious from the parameter.

## Testing

`jsrex test 'projects/dominux/tests/**/*.test.js'` must pass. Tests for a
request parse a hand-built packet and assert the exact bytes of the reply. A
test that only asserts "does not throw" is dead weight.

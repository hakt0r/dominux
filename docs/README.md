# dominux documentation

An index of the design and coverage pages in this directory.

| File | What it answers |
| --- | --- |
| [`PROTOCOL.md`](./PROTOCOL.md) | Which core and extension requests are implemented, with wire opcodes and per-extension not-implemented lists. |
| [`CONSTANTS.md`](./CONSTANTS.md) | Every exported name and numeric value from `src/protocol/*.js`, including the extension registry. |
| [`ARCHITECTURE.md`](./ARCHITECTURE.md) | How a tick flows through connection, dispatch, state and the backend, and which file owns what. |
| [`BACKEND.md`](./BACKEND.md) | The C shim ABI, struct offsets, ioctl numbers, DRM/KMS flow and Vulkan entry points. |
| [`RUNTIME-GAPS.md`](./RUNTIME-GAPS.md) | Runtime primitives dominux needs, which are resolved, and which are still required. |
| [`BUNDLES.md`](./BUNDLES.md) | Session profiles, the inherit → system → bundle policy, and the systemd display manager. |
| [`BACKLOG.md`](./BACKLOG.md) | Open defects with live evidence, suspected cause and the intended fix. |

Related top-level pages:

| File | What it answers |
| --- | --- |
| [`../README.md`](../README.md) | Project story, status table, smoke commands and layout. |
| [`../ROADMAP.md`](../ROADMAP.md) | Bring-up checklist and planned work. |
| [`../AGENTS.md`](../AGENTS.md) | Local coding rules for protocol, server, extension and backend code. |
| [`../src/ext/README.md`](../src/ext/README.md) | The extension handler contract. |
| [`../src/server/core/README.md`](../src/server/core/README.md) | The core handler map and per-family files. |
| [`../native/README.md`](../native/README.md) | The native shim and its build. |

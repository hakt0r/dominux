export const audio = Object.freeze({ name: 'audio', description: 'dominux sound server (PulseAudio/PipeWire compatible)', scope: 'session',
  kind: 'daemon', provides: ['pulse', 'pipewire'], component: 'sound', exec: { builtin: 'audio' },
  inherit: 'nested', prefer: 'builtin', wants: ['dbus'], after: ['dbus'], sockets: [{ name: 'pulse', path: 'pulse/native', mode: 0o600, activation: 'eager' },
    { name: 'pipewire', path: 'pipewire-0', mode: 0o600, activation: 'eager' },],
  ready: 'notify', restart: 'on-failure', devices: ['/dev/snd'], cgroup: { tasksMax: 256, memoryHigh: '512M' },
  env: { PULSE_RUNTIME_PATH: '{runtime}/pulse', PIPEWIRE_RUNTIME_DIR: '{runtime}' }, health: { kind: 'socket', path: 'pulse/native' }, enabledBy: ['dominux'],})

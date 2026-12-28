export const secrets = Object.freeze({ name: 'secrets', description: 'secret service', scope: 'session', kind: 'daemon', provides: ['secrets'],
  component: 'secrets', exec: { binary: 'gnome-keyring-daemon', args: ['--replace', '--components=secrets', '--daemonize'] },
  inherit: 'nested', prefer: 'system', wants: ['dbus'], after: ['dbus'], ready: 'immediate', restart: 'on-failure', enabledBy: ['dominux'],})

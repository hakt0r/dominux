// args — the smallest argument parser that covers the CLI surface.

const BOOLEANS = new Set([
  'help', 'version', 'json', 'quiet', 'verbose', 'force', 'yes', 'dry-run', 'now', 'tui',
  'plain', 'sign', 'check', 'system', 'service', 'nested', 'headless', 'no-service',
  'no-strip', 'no-deploy', 'allow-dirty', 'h', 'inherit', 'bundle', 'plan', 'stop', 'session-list',
  'html', 'webkit', 'daemon', 'reindex',
])

const camel = (name) => name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())

export const parse = (argv = []) => {
  const flags = {}
  const positional = []
  for (let index = 0; index < argv.length; index++) {
    const arg = String(argv[index])
    if (arg === '--') {
      positional.push(...argv.slice(index + 1))
      break
    }
    if (!arg.startsWith('-') || arg === '-') {
      positional.push(arg)
      continue
    }
    const trimmed = arg.replace(/^--?/, '')
    const equals = trimmed.indexOf('=')
    if (equals >= 0) {
      flags[camel(trimmed.slice(0, equals))] = trimmed.slice(equals + 1)
      continue
    }
    const next = argv[index + 1]
    if (BOOLEANS.has(trimmed) || next === undefined || String(next).startsWith('-')) {
      flags[camel(trimmed)] = true
      continue
    }
    flags[camel(trimmed)] = next
    index += 1
  }
  return { flags, positional }
}

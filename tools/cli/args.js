const BOOLEANS = new Set([
  'help',
  'version',
  'json',
  'quiet',
  'verbose',
  'force',
  'yes',
  'dry-run',
  'now',
  'tui',
  'plain',
  'sign',
  'check',
  'system',
  'service',
  'manager',
  'bootsplash',
  'nested',
  'headless',
  'no-service',
  'no-strip',
  'no-deploy',
  'allow-dirty',
  'h',
  'inherit',
  'bundle',
  'plan',
  'stop',
  'session-list',
  'html',
  'webkit',
  'daemon',
  'reindex',
  'settings',
])
const camel = (name) => name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())
const consume_flag = (argv, index, flags) => {
  const trimmed = String(argv[index]).replace(/^--?/, ''), equals = trimmed.indexOf('=')
  if (equals >= 0) {
    flags[camel(trimmed.slice(0, equals))] = trimmed.slice(equals + 1)
    return index
  }
  const next = argv[index + 1]
  if (BOOLEANS.has(trimmed) || next === undefined || String(next).startsWith('-')) {
    flags[camel(trimmed)] = true
    return index
  }
  flags[camel(trimmed)] = next
  return index + 1
}
export const parse = (argv = []) => {
  const flags = {}, positional = []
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
    index = consume_flag(argv, index, flags)
  }
  return { flags, positional }
}

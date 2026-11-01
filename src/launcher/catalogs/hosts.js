// hosts — the Host blocks in ~/.ssh/config, which is the cheapest useful
// "object source" after applications: an alias is already a command argument.

import { env, readFile } from 'rt:io'
import { create_object } from '../model.js'

const WILDCARD = /[*?!]/
const HOST_LINE = /^Host\s+(.*)$/i
const MATCH_LINE = /^Match\s+/i
const DIRECTIVE = /^([A-Za-z][A-Za-z0-9]*)\s+(.*)$/
const the_null = () => null

export const ssh_config_path = (read_env = env) => `${read_env('HOME') ?? '/'}/.ssh/config`

const empty_host = (alias) => ({ alias, hostname: '', user: '', port: '' })

const apply_directive = (hosts, targets, key, value) => {
  const name = key.toLowerCase()
  if (name !== 'hostname' && name !== 'user' && name !== 'port') return
  for (const target of targets) {
    const host = hosts.get(target)
    if (host !== undefined) host[name] = value
  }
}

export const parse_ssh_config = (text) => {
  const hosts = new Map()
  let targets = []
  for (const line of String(text ?? '').split('\n')) {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue
    if (MATCH_LINE.test(trimmed)) {
      targets = []
      continue
    }
    const block = HOST_LINE.exec(trimmed)
    if (block !== null) {
      targets = []
      for (const name of block[1].split(/\s+/)) {
        if (name === '' || WILDCARD.test(name) || hosts.has(name)) continue
        hosts.set(name, empty_host(name))
        targets.push(name)
      }
      continue
    }
    const directive = DIRECTIVE.exec(trimmed)
    if (directive !== null) apply_directive(hosts, targets, directive[1], directive[2].trim())
  }
  return [...hosts.values()]
}

const detail_of = (host) => {
  const target = host.hostname === '' ? host.alias : host.hostname
  const user = host.user === '' ? '' : `${host.user}@`
  const port = host.port === '' ? '' : `:${host.port}`
  return `${user}${target}${port}`
}

export const host_object = (host) =>
  create_object({
    id: `host:${host.alias}`,
    type: 'host',
    label: host.alias,
    detail: detail_of(host),
    source: 'ssh',
    payload: Object.freeze({ ...host }),
  })

export const scan_hosts = async ({ path = ssh_config_path(), read = readFile } = {}) => {
  const text = await read(path, { encoding: 'utf8' }).catch(the_null)
  if (text === null) return []
  return parse_ssh_config(text).map(host_object).filter((object) => object !== null)
}

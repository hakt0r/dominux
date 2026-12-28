const REPORT_TYPE = Object.freeze({ INPUT: 1, OUTPUT: 2, FEATURE: 3 })
const MAIN_TAGS = Object.freeze({ INPUT: 8, OUTPUT: 9, COLLECTION: 10, FEATURE: 11, END_COLLECTION: 12 })
const GLOBAL_TAGS = Object.freeze({
  USAGE_PAGE: 0, LOGICAL_MIN: 1, LOGICAL_MAX: 2, REPORT_SIZE: 7, REPORT_ID: 8, REPORT_COUNT: 9,
  PUSH: 10, POP: 11,
})

const fail = (message) => new Error(`hogp: ${message}`)

const read_unsigned = (bytes, offset, size) => {
  let value = 0
  for (let index = 0; index < size; index += 1) value += bytes[offset + index] * (2 ** (8 * index))
  return value
}

const empty_global = () => ({ usage_page: 0, report_size: 0, report_count: 0, report_id: 0 })

const record_report = (reports, global, type) => {
  const key = `${global.report_id}:${type}`
  const bits = global.report_size * global.report_count
  const previous = reports.get(key) ?? {
    id: global.report_id,
    type,
    bit_size: 0,
    report_count: 0,
    fields: 0,
  }
  previous.bit_size += bits
  previous.report_count += global.report_count
  previous.fields += 1
  reports.set(key, previous)
}

const apply_global = (tag, value, global, stack) => {
  if (tag === GLOBAL_TAGS.USAGE_PAGE) global.usage_page = value
  else if (tag === GLOBAL_TAGS.REPORT_SIZE) global.report_size = value
  else if (tag === GLOBAL_TAGS.REPORT_COUNT) global.report_count = value
  else if (tag === GLOBAL_TAGS.REPORT_ID) global.report_id = value
  else if (tag === GLOBAL_TAGS.PUSH) stack.push({ ...global })
  else if (tag === GLOBAL_TAGS.POP && stack.length > 0) Object.assign(global, stack.pop())
  return tag === GLOBAL_TAGS.REPORT_ID
}

const apply_main = (tag, reports, global) => {
  if (tag === MAIN_TAGS.INPUT) record_report(reports, global, REPORT_TYPE.INPUT)
  else if (tag === MAIN_TAGS.OUTPUT) record_report(reports, global, REPORT_TYPE.OUTPUT)
  else if (tag === MAIN_TAGS.FEATURE) record_report(reports, global, REPORT_TYPE.FEATURE)
}

export const parse_report_map = (input) => {
  if (!(input instanceof Uint8Array)) return fail('report map must be bytes')
  if (input.length === 0) return fail('empty report map')
  const reports = new Map()
  const stack = []
  const global = empty_global()
  let has_report_ids = false
  let offset = 0
  while (offset < input.length) {
    const prefix = input[offset]
    offset += 1
    if (prefix === 0xfe) {
      if (offset + 2 > input.length) return fail('truncated long item')
      const size = input[offset]
      offset += 2
      if (offset + size > input.length) return fail('truncated long item data')
      offset += size
      continue
    }
    const size_code = prefix & 0x03
    const size = size_code === 3 ? 4 : size_code
    if (offset + size > input.length) return fail('truncated HID item')
    const value = read_unsigned(input, offset, size)
    offset += size
    const type = (prefix >> 2) & 0x03
    const tag = prefix >> 4
    if (type === 1) {
      if (apply_global(tag, value, global, stack)) has_report_ids = true
    } else if (type === 0) {
      apply_main(tag, reports, global)
    }
  }
  const list = [...reports.values()].map((report) => ({
    ...report,
    byte_size: Math.ceil(report.bit_size / 8),
  }))
  return {
    reports: list,
    report_count: list.length,
    has_report_ids,
    uses_report_ids: has_report_ids || list.some((report) => report.id > 0),
    max_report_id: list.reduce((max, report) => Math.max(max, report.id), 0),
  }
}

export const find_report_info = (parsed, id, type) =>
  (parsed?.reports ?? []).find((report) => report.id === id && report.type === type) ?? null

import { dlopen, isPointer, pointerHandle, readMemory, writeMemory } from 'rt:ffi'
import { load_shim } from './shim.js'
import { KEYCODE_MAX, KEYCODE_MIN, MODIFIER_BITS, MODIFIER_NAMES } from 'rt:x11/server/keymap.js'
import {
  attach_modifiers, finalize_model, default_indicators, standard_compat,
  create_type_registry, key_record,
} from 'rt:x11/server/ext/xkb-model.js'

const LIBRARY = 'libxkbcommon.so.0'
const SYMBOLS = (
  {
    context_new: ['xkb_context_new', 'ptr(i32)'],
    context_unref: ['xkb_context_unref', 'void(ptr)'],
    keymap_names: ['xkb_keymap_new_from_names', 'ptr(ptr,ptr,i32)'],
    keymap_names2: ['xkb_keymap_new_from_names2', 'ptr(ptr,ptr,i32,i32)'],

    keymap_unref: ['xkb_keymap_unref', 'void(ptr)'],

    num_layouts: ['xkb_keymap_num_layouts', 'i32(ptr)'],
    layout_name: ['xkb_keymap_layout_get_name', 'ptr(ptr,i32)'],
    num_layouts_key: ['xkb_keymap_num_layouts_for_key', 'i32(ptr,i32)'],
    num_levels: ['xkb_keymap_num_levels_for_key', 'i32(ptr,i32,i32)'],
    key_syms: ['xkb_keymap_key_get_syms_by_level', 'i32(ptr,i32,i32,i32,ptr)'],
    key_mods: ['xkb_keymap_key_get_mods_for_level', 'i64(ptr,i32,i32,i32,ptr,i64)'],
    num_mods: ['xkb_keymap_num_mods', 'i32(ptr)'],
    mod_name: ['xkb_keymap_mod_get_name', 'ptr(ptr,i32)'],
    mod_index: ['xkb_keymap_mod_get_index', 'i32(ptr,str)'],
    mod_mask: ['xkb_keymap_mod_get_mask2', 'i32(ptr,i32)'],
    state_new: ['xkb_state_new', 'ptr(ptr)'],
    state_unref: ['xkb_state_unref', 'void(ptr)'],
    state_update_key: ['xkb_state_update_key', 'i32(ptr,i32,i32)'],
    state_update_mask: ['xkb_state_update_mask', 'i32(ptr,i32,i32,i32,i32,i32,i32)'],
    serialize_mods: ['xkb_state_serialize_mods', 'i32(ptr,i32)'],
    serialize_layout: ['xkb_state_serialize_layout', 'i32(ptr,i32)'],
    state_key_sym: ['xkb_state_key_get_one_sym', 'i32(ptr,i32)'],
    state_key_utf8: ['xkb_state_key_get_utf8', 'i32(ptr,i32,ptr,i64)'],
  }
)

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const the_error = (error) => error
const noop = () => {}

export const is_null_ptr = (value) => !isPointer(value) || pointerHandle(value) === 0
const alloc = async (shim, size) => shim.alloc(size)
const free = async (shim, ptr) => { if (ptr !== null && ptr !== undefined) await shim.free(ptr).catch(noop) }

const cstring = async (shim, text) => {
  const bytes = encoder.encode(`${text ?? ''}\0`)
  const ptr = await alloc(shim, bytes.length)
  await writeMemory(ptr, bytes)
  return ptr
}

const read_text = async (shim, ptr, limit = 256) => {
  if (is_null_ptr(ptr)) return null
  const bytes = await readMemory(ptr, limit).catch(the_error)
  if (bytes instanceof Error) return null
  const end = bytes.indexOf(0)
  return decoder.decode(end < 0 ? bytes : bytes.subarray(0, end))
}

const read_u32s = async (shim, ptr, count) => {
  if (count <= 0) return []
  const bytes = await readMemory(ptr, count * 4)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return Array.from({ length: count }, (_, index) => view.getUint32(index * 4, true))
}

const bind_symbols = async (lib) => {
  const entries = await Promise.all(Object.entries(SYMBOLS).map(async ([key, [name, signature]]) => {
    const symbol = await lib.symbol(name, signature).catch(the_error)
    return [key, symbol]
  }))
  const failed = entries.find(([, symbol]) => symbol instanceof Error)
  if (failed !== undefined) throw failed[1]
  return Object.fromEntries(entries)
}

const open_library = async () => {
  const lib = await dlopen(LIBRARY).catch(the_error)
  if (lib instanceof Error) throw lib
  const shim = await load_shim().catch(the_error)
  if (shim instanceof Error) {
    await lib.close().catch(noop)
    throw shim
  }
  const calls = await bind_symbols(lib).catch(async (error) => {
    await lib.close().catch(noop)
    throw error
  })
  return { lib, shim, calls }
}

const rules_block = async (shim, rmlvo) => {
  const values = [rmlvo.rules, rmlvo.model, rmlvo.layout, rmlvo.variant, rmlvo.options]
  const strings = await Promise.all(values.map((value) => cstring(shim, value ?? '')))
  const block = await alloc(shim, 40)
  await writeMemory(block, new Uint8Array(40))
  await Promise.all(strings.map((ptr, index) => shim.poke_ptr(block, index * 8, ptr)))
  const release = async () => {
    await Promise.all(strings.map((ptr) => free(shim, ptr)))
    await free(shim, block)
  }
  return { block, release }
}

const compile_keymap = async (calls, shim, context, rmlvo) => {
  const { block, release } = await rules_block(shim, rmlvo)
  let keymap = await calls.keymap_names.call(context, block, 0)
  if (is_null_ptr(keymap)) keymap = await calls.keymap_names2.call(context, block, 1, 0).catch(the_error)
  await release()
  if (keymap instanceof Error || is_null_ptr(keymap)) return null
  return keymap
}

const mod_tables = async (calls, keymap) => {
  const num_mods = await calls.num_mods.call(keymap)
  const real_indices = {}
  for (const name of MODIFIER_NAMES) real_indices[name] = await calls.mod_index.call(keymap, name)
  const bit_to_xbit = new Array(Math.max(16, num_mods)).fill(0)
  for (const name of MODIFIER_NAMES) {
    const index = real_indices[name]
    if (index >= 0 && index < bit_to_xbit.length) bit_to_xbit[index] = MODIFIER_BITS[name]
  }
  for (let index = 0; index < 8; index++) if (bit_to_xbit[index] === 0) bit_to_xbit[index] = 1 << index
  const raw_to_xbit = (raw, virtualMap) => {
    let out = 0
    for (let bit = 0; bit < 32; bit++) {
      if ((raw & (1 << bit)) === 0) continue
      if (bit < 8) {
        out |= bit_to_xbit[bit]
        continue
      }
      const real = virtualMap[bit] ?? 0
      for (let rbit = 0; rbit < 8; rbit++) if ((real & (1 << rbit)) !== 0) out |= bit_to_xbit[rbit]
    }
    return out & 0xff
  }
  const virtualMap = {}
  for (let index = 8; index < num_mods; index++) {
    const raw = await calls.mod_mask.call(keymap, index)
    virtualMap[index] = raw
  }
  return { real_indices, bit_to_xbit, virtualMap, raw_to_xbit }
}

const extract_key = async (calls, shim, keymap, code, registry, tables) => {
  const outptr = await alloc(shim, 8)
  const mods_buf = await alloc(shim, 64 * 4)
  const layouts = Math.max(1, Math.min(4, await calls.num_layouts_key.call(keymap, code) || 1))
  const groups = []
  const levelMasks = []
  for (let group = 0; group < layouts; group++) {
    const levels = Math.max(1, Math.min(8, await calls.num_levels.call(keymap, code, group) || 1))
    const syms = []
    const masks = []
    for (let level = 0; level < levels; level++) {
      await writeMemory(outptr, new Uint8Array(8))
      const count = await calls.key_syms.call(keymap, code, group, level, outptr)
      let sym = 0
      if (count > 0) {
        const symPtr = await shim.peek_ptr(outptr, 0)
        const values = await read_u32s(shim, symPtr, 1).catch(() => [])
        sym = values[0] ?? 0
      }
      syms.push(sym)
      await writeMemory(mods_buf, new Uint8Array(64 * 4))
      const found = Number(await calls.key_mods.call(keymap, code, group, level, mods_buf, 64n))
      const raw = await read_u32s(shim, mods_buf, Math.min(64, found))
      masks.push(raw.map((value) => tables.raw_to_xbit(value, tables.virtualMap)))
    }
    if (!masks.some((values) => values.includes(0))) masks[0] = [...(masks[0] ?? []), 0]
    groups.push(syms)
    levelMasks.push(masks)
  }
  await free(shim, outptr)
  await free(shim, mods_buf)
  return key_record({ code, groups, levelMasks, registry })
}

const virtual_mods_of = async (calls, shim, keymap, num_mods, tables) => {
  const names = []
  const map = []
  let mask = 0
  for (let index = 8; index < num_mods; index++) {
    const bit = index - 8
    if (bit >= 16) break
    const ptr = await calls.mod_name.call(keymap, index)
    const name = await read_text(shim, ptr, 64)
    if (name === null || name === '') continue
    names[bit] = name
    map[bit] = tables.raw_to_xbit(tables.virtualMap[index] ?? 0, tables.virtualMap)
    mask |= 1 << bit
  }
  return { mask, names, map, keymap: [] }
}


export const extract_model = async (calls, shim, keymap, rmlvo) => {
  const groups = Math.max(1, Math.min(4, await calls.num_layouts.call(keymap) || 1))
  const groupNames = []
  for (let group = 0; group < groups; group++) {
    const ptr = await calls.layout_name.call(keymap, group)
    const name = await read_text(shim, ptr, 128)
    groupNames.push(name ?? `Group${group + 1}`)
  }
  const tables = await mod_tables(calls, keymap)
  const registry = create_type_registry()
  const keys = new Map()
  for (let code = KEYCODE_MIN; code <= KEYCODE_MAX; code++) {
    keys.set(code, await extract_key(calls, shim, keymap, code, registry, tables))
  }
  const num_mods = await calls.num_mods.call(keymap)
  const virtual = await virtual_mods_of(calls, shim, keymap, num_mods, tables)
  const model = {
    rules: rmlvo.rules ?? 'evdev',
    model: rmlvo.model ?? 'pc105',
    layout: rmlvo.layout ?? 'us',
    variant: rmlvo.variant ?? '',
    options: rmlvo.options ?? '',
    groups,
    groupNames,
    types: registry.types,
    keys,
    modmap: null,
    vmods: virtual,
    compat: standard_compat(groups),
    indicators: default_indicators(),
    width: 4,
  }
  attach_modifiers(model, virtual)
  return finalize_model(model)
}


export const open_xkb = async (rmlvo) => {
  const opened = await open_library().catch(the_error)
  if (opened instanceof Error) return opened
  const { lib, shim, calls } = opened
  const context = await calls.context_new.call(0)
  if (is_null_ptr(context)) {
    await lib.close().catch(noop)
    return new Error('dominux: xkb_context_new failed')
  }
  const keymap = await compile_keymap(calls, shim, context, rmlvo).catch(the_error)
  if (keymap === null || is_null_ptr(keymap) || keymap instanceof Error) {
    await calls.context_unref.call(context).catch(noop)
    await lib.close().catch(noop)
    return keymap instanceof Error ? keymap : new Error('dominux: cannot compile xkb keymap')
  }
  return { lib, shim, calls, context, keymap, rmlvo }
}

export const build_native_state = async (opened) => {
  const { calls, keymap } = opened
  const state = await calls.state_new.call(keymap)
  if (is_null_ptr(state)) return new Error('dominux: xkb_state_new failed')
  return state
}

export const close_native = async (opened, state) => {
  const { lib, calls, context, keymap } = opened
  if (!is_null_ptr(state)) await calls.state_unref.call(state).catch(noop)
  if (!is_null_ptr(keymap)) await calls.keymap_unref.call(keymap).catch(noop)
  if (!is_null_ptr(context)) await calls.context_unref.call(context).catch(noop)
  await lib.close().catch(noop)
}

export const read_cstring = read_text

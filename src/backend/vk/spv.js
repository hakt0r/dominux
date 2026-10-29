// spv — base64 SPIR-V decode and shader module creation.

import { NULL, write_bytes } from '../shim.js'
import { entry, check, read_u64 } from './abi.js'
import { SHADER_MODULE_CREATE, write_shader_module_create } from './gfx.js'

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const VALUES = (() => {
  const table = new Int16Array(128).fill(-1)
  for (let index = 0; index < ALPHABET.length; index++) table[ALPHABET.charCodeAt(index)] = index
  return table
})()

export const decode_base64 = (text) => {
  const out = new Uint8Array(Math.floor((text.length * 3) / 4))
  let size = 0
  let buffer = 0
  let bits = 0
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    if (code === 61) break
    const value = code < 128 ? VALUES[code] : -1
    if (value < 0) continue
    buffer = ((buffer << 6) | value) & 0xffffff
    bits += 6
    if (bits < 8) continue
    bits -= 8
    out[size++] = (buffer >> bits) & 0xff
  }
  return out.subarray(0, size)
}

export const create_shader_module = async (ctx, shim, base64) => {
  const code = decode_base64(base64)
  const ptr = await shim.alloc(code.length)
  await write_bytes(ptr, code)
  const info = await shim.alloc(SHADER_MODULE_CREATE.size)
  await write_shader_module_create(info, { codeSize: code.length, code: ptr })
  const create = await entry(ctx, 'vkCreateShaderModule', 'i32(i64, ptr, ptr, ptr)')
  const out = await shim.alloc(8)
  check(await create(ctx.device, info, NULL, out), 'vkCreateShaderModule')
  return read_u64(out)
}

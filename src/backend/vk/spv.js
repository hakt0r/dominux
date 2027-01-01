import { NULL, write_bytes } from '../shim.js'
import { check, entry, read_u64 } from './abi.js'
import { SHADER_MODULE_CREATE, write_shader_module_create } from './gfx.js'
export const decode_base64 = (text) => {
  const clean = String(text).replace(/[^A-Za-z0-9+/=]/g, '').replace(/=+$/, '')
  const padded = clean + '='.repeat((4 - (clean.length % 4)) % 4)
  return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0))
}
export const create_shader_module = async (ctx, shim, base64) => {
  const code = decode_base64(base64)
  const ptr = await shim.alloc(code.length)
  await write_bytes(ptr, code)
  const info = await shim.alloc(SHADER_MODULE_CREATE.size)
  await write_shader_module_create(info, { codeSize: code.length, code: ptr })
  const create = await entry(ctx, 'vkCreateShaderModule', 'i32(i64, ptr, ptr, ptr)'), out = await shim.alloc(8)
  check(await create(ctx.device, info, NULL, out), 'vkCreateShaderModule')
  return read_u64(out)
}

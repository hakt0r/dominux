// upload-crop — Vulkan image uploads clamp and crop to the destination image.

import { test, assert } from 'test:runner'
import { crop_upload } from '../src/backend/vk/frame.js'

const image = { width: 4, height: 2, format: 44 }

const bytes_for = (width, height) => {
  const bytes = new Uint8Array(width * height * 4)
  for (let index = 0; index < width * height; index++) bytes.set([index, index, index, 0xff], index * 4)
  return bytes
}

await test('an upload inside the image passes through unchanged', () => {
  const bytes = bytes_for(2, 1)
  const cropped = crop_upload({ x: 1, y: 0, width: 2, height: 1, stride: 8, bytes }, image, 4)
  assert.equal(cropped.x, 1)
  assert.equal(cropped.width, 2)
  assert.equal(cropped.bytes, bytes, 'the original buffer is kept')
})

await test('an upload spilling off the left and top is cropped', () => {
  const cropped = crop_upload({ x: -1, y: -1, width: 4, height: 2, stride: 16, bytes: bytes_for(4, 2) }, image, 4)
  assert.equal(cropped.x, 0)
  assert.equal(cropped.y, 0)
  assert.equal(cropped.width, 3)
  assert.equal(cropped.height, 1)
  assert.equal(cropped.stride, 12)
  assert.deepEqual([...cropped.bytes.subarray(0, 4)], [5, 5, 5, 0xff], 'source (1,1) becomes the first texel')
})

await test('an upload spilling off the right and bottom is cropped', () => {
  const cropped = crop_upload({ x: 2, y: 1, width: 4, height: 4, stride: 16, bytes: bytes_for(4, 4) }, image, 4)
  assert.equal(cropped.x, 2)
  assert.equal(cropped.y, 1)
  assert.equal(cropped.width, 2)
  assert.equal(cropped.height, 1)
  assert.deepEqual([...cropped.bytes.subarray(0, 4)], [0, 0, 0, 0xff], 'source (0,0) is kept at the crop origin')
})

await test('an upload wholly outside the image is dropped', () => {
  assert.equal(crop_upload({ x: -4, y: 0, width: 2, height: 1, stride: 8, bytes: bytes_for(2, 1) }, image, 4), null)
  assert.equal(crop_upload({ x: 0, y: 2, width: 2, height: 1, stride: 8, bytes: bytes_for(2, 1) }, image, 4), null)
})

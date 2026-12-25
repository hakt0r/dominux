import { open_drm, pick_mode, add_fb2, set_crtc, prime_handle_to_fd, create_scanout_buffers, DRM_FORMAT_XRGB8888, DRM_FORMAT_MOD_LINEAR } from '../src/backend/drm.js'
import { create_vulkan, import_dmabuf } from '../src/backend/vulkan.js'
import { create_renderer } from '../src/backend/vk/renderer.js'
import { load_shim } from '../src/backend/shim.js'

const drm = await open_drm('/dev/dri/card1')
const connector = drm.connectors.find((entry) => entry.name === 'HDMI-A-1')
const mode = pick_mode(connector)
const crtcId = drm.resources.crtcs[0]
const buffers = await create_scanout_buffers(drm.fd, mode.hdisplay, mode.vdisplay)
const dumb = buffers[0]
console.log('dumb', dumb.dumb.pitch, dumb.dumb.size, 'fb', dumb.fbId)
const fd = await prime_handle_to_fd(drm.fd, dumb.dumb.handle)
const vulkan = await create_vulkan({})
const image = await import_dmabuf(vulkan, fd, mode.hdisplay, mode.vdisplay, dumb.dumb.pitch, DRM_FORMAT_XRGB8888, 0n, 0n)
console.log('import', image instanceof Error ? image.message : { w: image.width, h: image.height, format: image.format })
if (!(image instanceof Error)) {
  const renderer = await create_renderer(vulkan)
  renderer.queue({ kind: 'fill', target: image, x: 0, y: 0, width: mode.hdisplay, height: mode.vdisplay, color: { r: 1, g: 0, b: 0, a: 1 }, op: 'src' })
  const flushed = await renderer.flush({ wait: true }).catch((e) => e)
  console.log('flush', flushed instanceof Error ? flushed.message : 'ok')
  const shim = await load_shim()
  const bytes = await shim.read_bytes(dumb.dumb.mapPtr, 16)
  console.log('pixels', [...bytes])
}
try {
  await set_crtc(drm.fd, { crtcId, fbId: dumb.fbId, connectors: [connector.id], mode })
  console.log('dumb SETCRTC OK')
} catch (error) {
  console.log('dumb SETCRTC failed:', error.message)
}

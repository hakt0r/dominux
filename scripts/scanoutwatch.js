// scanoutwatch — observe the primary CRTC and report when a framebuffer has
// actually been committed. The server owns DRM master; a second non-master fd
// can still read the CRTC state, which is enough to prove a page flip.

import { args } from 'rt:os'
import { open_drm, IOCTL } from '../src/backend/drm.js'
import { load_shim } from '../src/backend/shim.js'
import * as S from '../src/backend/structs.js'

const POLL_MS = 250

const crtc_fb = async (shim, fd, crtc) => {
  const ptr = await shim.alloc(S.CRTC.size)
  await S.write_crtc(ptr, { crtcId: crtc })
  const rc = await shim.ioctl(fd, IOCTL.GETCRTC, ptr)
  if (rc < 0) {
    await shim.free(ptr)
    return -1
  }
  const info = await S.read_crtc(ptr)
  await shim.free(ptr)
  return info.fbId
}

const main = async () => {
  const [, ...rest] = args()
  const card = rest[0] ?? '/dev/dri/card0'
  const display = await open_drm(card)
  const crtc = display.resources.crtcs[0]
  if (crtc === undefined) {
    console.log('DOMINUX_MARKER: FAIL scanout no CRTC')
    return
  }
  const shim = await load_shim()
  console.log(`DOMINUX_MARKER: SCANOUTWATCH crtc=${crtc}`)
  let previous = null
  for (;;) {
    const fb = await crtc_fb(shim, display.fd, crtc)
    if (previous !== null && fb > 0 && fb !== previous) {
      console.log(`DOMINUX_MARKER: SCANOUT_FB crtc=${crtc} fb=${fb} from=${previous}`)
    }
    previous = fb
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
  }
}

await main().catch((error) => {
  console.log(`DOMINUX_MARKER: FAIL scanout ${error.message}`)
})

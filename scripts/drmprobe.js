// drmprobe — print the KMS resource model the server sees. Diagnostic only.

import { args } from 'rt:os'
import { open_drm, cursor_max_size, IOCTL } from '../src/backend/drm.js'
import { object_properties } from '../src/backend/drm_atomic.js'
import { load_shim } from '../src/backend/shim.js'
import { u32_array, DRM_MODE_OBJECT_PLANE } from '../src/backend/drm_common.js'
import * as S from '../src/backend/structs.js'

const properties_text = (properties) =>
  [...properties.entries()].map(([name, entry]) => `${name}=${entry.value}`).join(',')

const main = async () => {
  const [, ...rest] = args()
  const card = rest[0] ?? '/dev/dri/card0'
  const drm = await open_drm(card)
  const shim = await load_shim()
  console.log(`DRMPROBE card=${card} fd=${drm.fd} crtcs=${drm.resources.crtcs.join(',')}`)
  const cursorMax = await cursor_max_size(drm.fd)
  console.log(`DRMPROBE cursor-max=${cursorMax.width}x${cursorMax.height}`)
  console.log(`DRMPROBE connectors=${drm.connectors.map((c) => `${c.name}:${c.connected}:crtc=${c.crtcId}`).join(',')}`)

  const res = await shim.alloc(S.PLANE_RES.size)
  await S.write_plane_res(res, {})
  const first = await shim.ioctl(drm.fd, IOCTL.GET_PLANE_RESOURCES, res)
  console.log(`DRMPROBE plane-res-first rc=${first}`)
  const counts = await S.read_plane_res(res)
  const idsBuf = await shim.alloc(Math.max(1, counts.countPlanes) * 4)
  await S.write_plane_res(res, { planeIdPtr: idsBuf, countPlanes: counts.countPlanes })
  const second = await shim.ioctl(drm.fd, IOCTL.GET_PLANE_RESOURCES, res)
  console.log(`DRMPROBE plane-res-second rc=${second} count=${counts.countPlanes}`)
  const ids = counts.countPlanes === 0 ? [] : await u32_array(idsBuf, counts.countPlanes)
  console.log(`DRMPROBE planes=${ids.join(',')}`)

  for (const id of ids) {
    const plane = await shim.alloc(S.GET_PLANE.size)
    await S.write_get_plane(plane, { planeId: id })
    const rc = await shim.ioctl(drm.fd, IOCTL.GET_PLANE, plane)
    if (rc < 0) {
      console.log(`DRMPROBE plane=${id} GET_PLANE rc=${rc}`)
      await shim.free(plane)
      continue
    }
    const info = await S.read_get_plane(plane)
    await shim.free(plane)
    const props = await object_properties(drm.fd, id, DRM_MODE_OBJECT_PLANE).catch((error) => new Error(error.message))
    const text = props instanceof Error ? `error=${props.message}` : properties_text(props)
    console.log(`DRMPROBE plane=${id} crtc=${info.crtcId} fb=${info.fbId} possible=0x${info.possibleCrtcs.toString(16)} formats=${info.countFormatTypes} props={${text}}`)
  }
}

await main().catch((error) => {
  console.log(`DRMPROBE FAIL ${error.message}`)
})

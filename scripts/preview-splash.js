import { mkdir, writeFile } from 'rt:io'
import { Command } from 'rt:process'
import { create_splash, load_splash_assets } from '../src/server/splash.js'
import { palette_of } from '../src/bar/theme.js'

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const DIST = `${ROOT}/dist`

const LINES = [
  '[    0.000000] Linux version 6.12.9-dominux (anx@host3) (gcc 14.4.0) #1 SMP PREEMPT',
  '[    0.000000] Command line: BOOT_IMAGE=/vmlinuz root=PARTUUID=4f2a ro quiet',
  '[    0.104122] x86/fpu: Supporting XSAVE feature 0x001: x87 floating point registers',
  '[    0.318804] ACPI: Core revision 20240827',
  '[    0.612431] pci 0000:00:02.0: [8086:7d55] type 00 class 0x030000',
  '[    1.204771] i915 0000:00:02.0: [drm] VT-d active for gfx access',
  '[    1.992310] EXT4-fs (nvme0n1p3): mounted filesystem with ordered data mode',
  '[    2.410559] systemd[1]: systemd 257.7-1 running in system mode',
  'Starting systemd-journald.service...',
  'Started systemd-journald.service.',
  'Starting systemd-udevd.service...',
  'Started systemd-udevd.service.',
  'Starting NetworkManager.service...',
  'Started NetworkManager.service.',
  'Starting bluetooth.service...',
  'Started bluetooth.service.',
  'Starting i3.service...',
  'Started i3.service.',
  'Starting dominux-server.service...',
  'Started dominux-server.service.',
  'Starting session.target...',
  'Reached target Multi-User System.',
  'Failed cups.service.',
  'Starting dominux-session.service...',
]

const console_row = (line) => line.slice(0, 80)

const CONSOLE_LINES = [
  '[    0.000000] random: crng init done',
  '[    0.000000] Run /init as init process',
  ...LINES.map(console_row),
]

const the_error = (error) => error
const the_null = () => null

const snapshot_of = ({ width, height, scale, lines, mode, state }) => ({
  mode,
  state,
  progress: 0.68,
  elapsed: 42,
  uptime: 3 * 86400 + 4 * 3600 + 12 * 60,
  host: 'host3',
  kernel: '6.12.9-dominux',
  lines,
  seq: lines.length,
  label: lines[lines.length - 1],
  current: lines[lines.length - 1],
})

const ppm_bytes = (frame) => {
  const header = new TextEncoder().encode(`P6\n${frame.width} ${frame.height}\n255\n`)
  const rgb = new Uint8Array(frame.width * frame.height * 3)
  for (let index = 0; index < frame.width * frame.height; index++) {
    const at = index * 4
    rgb[index * 3] = frame.pixels[at + 2]
    rgb[index * 3 + 1] = frame.pixels[at + 1]
    rgb[index * 3 + 2] = frame.pixels[at]
  }
  const out = new Uint8Array(header.length + rgb.length)
  out.set(header)
  out.set(rgb, header.length)
  return out
}

const convert = async (ppm, png) => {
  const result = await new Command('convert', {
    args: [ppm, png],
    stdin: 'null',
    stdout: 'null',
    stderr: 'null',
  }).output().catch(the_error)
  return result instanceof Error || result.success !== true ? null : png
}

const render = async ({ name, width, height, scale, lines, mode, state }) => {
  const snapshot = snapshot_of({ width, height, scale, lines, mode, state })
  const boot = { dismissed: false, update: () => snapshot, snapshot: () => snapshot }
  const assets = await load_splash_assets({ width, height, scale, palette: palette_of({}), boot })
  const splash = create_splash({ assets })
  const frame = splash.frame(0)
  if (frame === null) throw new Error(`splash-preview: ${name} produced no frame`)
  const ppm = `${DIST}/splash-preview${name}.ppm`
  const png = `${DIST}/splash-preview${name}.png`
  await writeFile(ppm, ppm_bytes(frame))
  const converted = await convert(ppm, png)
  console.log(`splash-preview: ${ppm}`)
  console.log(`splash-preview: ${converted ?? `${png} (ImageMagick convert unavailable)`}`)
  return { ppm, png: converted }
}

await mkdir(DIST).catch(the_null)
await render({ name: '', width: 1920, height: 1080, scale: 2, lines: LINES, mode: 'journal', state: 'starting' })
await render({ name: '-1x', width: 956, height: 1011, scale: 1, lines: CONSOLE_LINES, mode: 'console', state: 'console' })

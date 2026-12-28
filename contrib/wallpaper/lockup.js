// lockup — the wallpaper's mark and wordmark geometry. Shared by the canvas
// source and the regression tests so the lockup stays centered on the screen.

export const MARK_SIZE = 18
export const MARK_OFFSET = 7
export const MARK_GAP = 23
export const TITLE = 'dominux'
export const TAGLINE = 'X11  ·  DRM  ·  VULKAN'
export const TITLE_FONT = '500 42px "DejaVu Sans Mono", ui-monospace, monospace'
export const TAGLINE_FONT = '400 15px "DejaVu Sans Mono", ui-monospace, monospace'
export const TITLE_TRACKING = '5px'
export const TAGLINE_TRACKING = '3px'

export const wallpaper_lockup = (width, height, titleWidth) => {
  const textX = MARK_SIZE + MARK_OFFSET + MARK_GAP
  const blockWidth = textX + titleWidth
  const left = Math.round((width - blockWidth) / 2)
  const baseline = Math.round(height / 2)
  return {
    blockWidth,
    centerX: width / 2,
    mark: { x: left, y: baseline - 26, size: MARK_SIZE, offset: MARK_OFFSET },
    title: { x: left + textX, y: baseline },
    tagline: { x: left + textX + 2, y: baseline + 30 },
  }
}

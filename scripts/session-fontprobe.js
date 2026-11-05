// session-fontprobe — asks the bar's own typeface loader which face it gets
// inside the guest. The user's complaint is a pixelated strip, so the rig must
// prove the TTF is found where src/bar/typeface.js looks, not just that a file
// exists somewhere.

import { create_typeface, font_candidates } from '../src/bar/typeface.js'

const face = await create_typeface({ height: 24 })
const kind = face === null
  ? 'bitmap'
  : `ttf size=${face.size} ascent=${face.ascent} advance=${face.width('M')}`
console.log(`font ${kind} candidates=${font_candidates().join(' ')}`)

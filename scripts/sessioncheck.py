#!/usr/bin/env python3
"""Judge the dominux boot stages from QMP screendumps and the serial log.

usage: sessioncheck.py greeter IMAGE
       sessioncheck.py session IMAGE [--bar-height N]
       sessioncheck.py tree CONSOLE OUT

The greeter check looks for the sign-in card (the panel-coloured block), the
cyan/violet accents the card is built from, and the wordmark/user glyphs. The
session check finds the top strip painted in the bar's panel colour, then the
largest xterm-coloured rectangle below it, and asserts it is tiled full width
with its top edge below the bar (the strut is reserved). Thresholds are far
below the values measured on real frames, so a layout tweak does not turn a
real image into a false failure. `tree` unpacks the base64 i3 tree the session
prints on the console.
"""

import base64
import json
import sys

import numpy as np
from PIL import Image

PANEL = (18, 18, 29)
ACCENT = (34, 211, 238)
VIOLET = (167, 139, 250)
TEXT = (231, 231, 242)
DIM = (124, 124, 156)
XTERM = (16, 16, 16)

PANEL_TOL = 6
ACCENT_TOL = 30
VIOLET_TOL = 45
TEXT_TOL = 45
DIM_TOL = 40
XTERM_TOL = 6

TREE_BEGIN = 'DOMINUX_MARKER: I3_TREE_B64_BEGIN'
TREE_END = 'DOMINUX_MARKER: I3_TREE_B64_END'


def parse_args(argv):
    options = {}
    index = 0
    while index < len(argv):
        key = argv[index]
        if not key.startswith('--'):
            raise SystemExit('sessioncheck: bad argument %s' % key)
        options[key[2:].replace('-', '_')] = argv[index + 1]
        index += 2
    return options


def load(path):
    return np.asarray(Image.open(path).convert('RGB')).astype(np.int16)


def near(image, color, tolerance):
    return np.abs(image - np.asarray(color, dtype=np.int16)).max(axis=2) <= tolerance


def count(image, color, tolerance):
    return int(near(image, color, tolerance).sum())


def luma(image):
    return image[:, :, 0] * 0.2126 + image[:, :, 1] * 0.7152 + image[:, :, 2] * 0.0722


def bright_colours(image):
    quantised = ((image.clip(0, 255) // 16) * 16).reshape(-1, 3)
    values = quantised.astype(np.float64)
    level = values[:, 0] * 0.2126 + values[:, 1] * 0.7152 + values[:, 2] * 0.0722
    bright = quantised[level >= 90]
    if len(bright) == 0:
        return []
    colours, counts = np.unique(bright, axis=0, return_counts=True)
    return [tuple(int(value) for value in colour) for colour, seen in zip(colours, counts) if seen >= 20]


def panel_block(mask):
    height, width = mask.shape
    rows = mask.sum(axis=1)
    cols = mask.sum(axis=0)
    tallest = int(rows.max()) if rows.size else 0
    widest = int(cols.max()) if cols.size else 0
    if tallest < 0.08 * width or widest < 0.08 * height:
        return None
    good_rows = [index for index, value in enumerate(rows) if value > 0.5 * tallest]
    good_cols = [index for index, value in enumerate(cols) if value > 0.5 * widest]
    return good_cols[0], good_rows[0], good_cols[-1] + 1, good_rows[-1] + 1


def report(stage, image, values):
    print('sessioncheck: %s %dx%d %s' % (stage, image.shape[1], image.shape[0],
                                        ' '.join('%s=%s' % (key, value) for key, value in values)))


def check_greeter(path):
    image = load(path)
    height, width = image.shape[:2]
    panel_mask = near(image, PANEL, PANEL_TOL)
    panel = int(panel_mask.sum())
    accent = count(image, ACCENT, ACCENT_TOL)
    violet = count(image, VIOLET, VIOLET_TOL)
    text = count(image, TEXT, TEXT_TOL)
    dim = count(image, DIM, DIM_TOL)
    title_band = image[: int(0.32 * height)]
    title_text = int((luma(title_band) >= 120).sum())
    box = panel_block(panel_mask)
    inside_accent = 0
    card = (0, 0, 0, 0)
    if box is not None:
        x0, y0, x1, y1 = box
        card = (x1 - x0, y1 - y0, x0, y0)
        inside_accent = count(image[y0:y1, x0:x1], ACCENT, ACCENT_TOL)
    colours = len(bright_colours(image))
    report('greeter', image, [('panel', panel), ('accent', accent), ('violet', violet),
                              ('text', text), ('dim', dim), ('title_text', title_text),
                              ('card_w', card[0]), ('card_h', card[1]), ('card_x', card[2]),
                              ('card_y', card[3]), ('card_accent', inside_accent),
                              ('colours', colours)])
    reasons = []
    if panel < 0.05 * width * height:
        reasons.append('the sign-in card is missing (panel pixels=%d)' % panel)
    if accent < 300:
        reasons.append('no cyan card furniture (accent pixels=%d)' % accent)
    if violet < 300:
        reasons.append('no violet button/mark pixels (violet pixels=%d)' % violet)
    if text < 120:
        reasons.append('no wordmark/user glyphs (text pixels=%d)' % text)
    if title_text < 100:
        reasons.append('no wordmark glyphs in the top band (bright pixels=%d)' % title_text)
    if box is None:
        reasons.append('no card-shaped block of panel colour')
    else:
        if card[0] < 0.30 * width:
            reasons.append('the card block is too narrow (%d of %d)' % (card[0], width))
        if card[1] < 0.18 * height:
            reasons.append('the card block is too short (%d of %d)' % (card[1], height))
        if abs(card[2] + card[0] / 2 - width / 2) > 0.25 * width:
            reasons.append('the card is not centred (x=%d w=%d on %d)' % (card[2], card[0], width))
        if inside_accent < 60:
            reasons.append('no cyan furniture inside the card (pixels=%d)' % inside_accent)
    if colours < 3:
        reasons.append('fewer than three distinct bright colours (%d)' % colours)
    return reasons


def detect_bar_height(image):
    height, width = image.shape[:2]
    rows = near(image, PANEL, 10).mean(axis=1)
    bar = 0
    for y in range(min(height, max(8, int(0.25 * height)))):
        if rows[y] >= 0.30:
            bar = y + 1
        elif y > 3 and rows[y] < 0.10:
            break
    return bar


def terminal_box(image, bar_height):
    height, width = image.shape[:2]
    mask = near(image, XTERM, XTERM_TOL)
    body = mask[bar_height:]
    if body.size == 0:
        return None
    row_fraction = body.mean(axis=1)
    rows = [index for index, value in enumerate(row_fraction) if value >= 0.25]
    if len(rows) < 8:
        return None
    top, bottom = rows[0], rows[-1]
    band = mask[bar_height + top:bar_height + bottom + 1]
    col_fraction = band.mean(axis=0)
    cols = [index for index, value in enumerate(col_fraction) if value >= 0.25]
    if len(cols) < 8:
        return None
    return cols[0], bar_height + top, cols[-1] + 1, bar_height + bottom + 1


def check_session(path, bar_height):
    image = load(path)
    height, width = image.shape[:2]
    expected = bar_height if bar_height is not None and bar_height > 0 else detect_bar_height(image)
    reasons = []
    if expected < 8 or expected > int(0.25 * height):
        reasons.append('no dominux bar strip at the top (height=%d)' % expected)
        expected = max(0, min(expected, height))
    strip = image[:expected]
    strip_panel = float(near(strip, PANEL, 10).mean()) if strip.size else 0.0
    accent = count(strip, ACCENT, ACCENT_TOL)
    text = count(strip, TEXT, TEXT_TOL)
    strip_luma = np.rint(luma(strip)).astype(np.int16).reshape(-1)
    levels = int(np.unique(strip_luma).size)
    ink = int((strip_luma >= 90).sum())
    box = terminal_box(image, expected)
    report('session', image, [('bar_h', expected), ('bar_panel', '%.2f' % strip_panel),
                              ('bar_accent', accent), ('bar_text', text), ('bar_ink', ink),
                              ('strip_luma_levels', levels), ('term_box', box),
                              ('colours', len(bright_colours(image)))])
    if strip_panel < 0.30:
        reasons.append('the top bar is not painted in the panel colour (%.0f%%)' % (100 * strip_panel))
    if accent < 12:
        reasons.append('no cyan text/accent in the top bar (pixels=%d)' % accent)
    if ink < 200:
        reasons.append('no bar glyphs in the top bar (bright pixels=%d)' % ink)
    if box is None:
        reasons.append('no large xterm-coloured window below the bar')
    else:
        x0, y0, x1, y1 = box
        term_w, term_h = x1 - x0, y1 - y0
        crop = image[y0:y1, x0:x1]
        solid = float(near(crop, XTERM, XTERM_TOL).mean())
        ink = int((luma(crop) >= 80).sum())
        print('sessioncheck: terminal %dx%d+%d+%d solid=%.2f ink=%d' % (term_w, term_h, x0, y0, solid, ink))
        if y0 < expected - 2:
            reasons.append('the terminal starts at y=%d, above the bar strut (bar=%d)' % (y0, expected))
        if term_w < 0.30 * width:
            reasons.append('the terminal is too narrow (%d of %d)' % (term_w, width))
        if term_h < 0.20 * (height - expected):
            reasons.append('the terminal is too short (%d of %d)' % (term_h, height - expected))
        if solid < 0.35:
            reasons.append('the terminal crop is not mostly xterm background (%.0f%%)' % (100 * solid))
        if ink < 100:
            reasons.append('the terminal window has almost no text (%d pixels)' % ink)
    red = int(((image[:, :, 0] > 180) & (image[:, :, 1] < 80) & (image[:, :, 2] < 80)).sum())
    if red > 5000:
        reasons.append('a red test-client block is on screen (red pixels=%d)' % red)
    if len(bright_colours(image)) < 3:
        reasons.append('fewer than three distinct bright colours')
    return reasons


def check_desktop(path, bar_height):
    """The desktop below the bar must show the wallpaper, not a solid fill.

    The session floats its terminal so the root windows and the compositor's
    root-pixmap path are actually visible; a photo quantises into far more
    colours than the theme background.
    """
    image = load(path)
    height, width = image.shape[:2]
    top = bar_height if bar_height is not None and bar_height > 0 else detect_bar_height(image)
    region = image[max(0, top):]
    if region.size == 0:
        return ['the desktop region below the bar is empty']
    quantised = (region // 16).reshape(-1, 3)
    colours = int(len(np.unique(quantised, axis=0)))
    background = np.asarray((8, 8, 15), dtype=np.int16)
    off_background = float((np.abs(region - background).max(axis=2) > 18).mean())
    report('desktop', image, [('bar_h', top), ('colours', colours),
                              ('off_bg', '%.2f' % off_background)])
    reasons = []
    if colours < 24:
        reasons.append('the desktop is a flat fill, not the wallpaper (colours=%d)' % colours)
    if off_background < 0.25:
        reasons.append('the desktop is mostly the theme background (%.0f%% not background)'
                       % (100 * off_background))
    return reasons


def extract_tree(console_path, out_path):
    with open(console_path, 'rb') as handle:
        text = handle.read().decode('latin-1')
    lines = [line.strip() for line in text.splitlines()]
    if TREE_BEGIN not in lines or TREE_END not in lines:
        print('sessioncheck: no i3 tree markers in %s' % console_path)
        return 1
    start = lines.index(TREE_BEGIN) + 1
    end = lines.index(TREE_END)
    payload = ''.join(line for line in lines[start:end] if line and not line.startswith('DOMINUX_MARKER'))
    try:
        tree = json.loads(base64.b64decode(payload, validate=False).decode('utf-8'))
    except (ValueError, UnicodeDecodeError) as error:
        print('sessioncheck: cannot decode the i3 tree: %s' % error)
        return 1
    with open(out_path, 'w', encoding='utf-8') as handle:
        json.dump(tree, handle, indent=2)
        handle.write('\n')
    print('sessioncheck: i3 tree -> %s' % out_path)
    return 0


def main(argv):
    if len(argv) < 3:
        raise SystemExit(__doc__)
    mode, path = argv[1], argv[2]
    options = parse_args(argv[3:])
    if mode == 'greeter':
        reasons = check_greeter(path)
    elif mode == 'session':
        bar_height = options.get('bar_height')
        reasons = check_session(path, int(bar_height) if bar_height is not None else None)
    elif mode == 'desktop':
        bar_height = options.get('bar_height')
        reasons = check_desktop(path, int(bar_height) if bar_height is not None else None)
    elif mode == 'tree':
        if 'out' not in options:
            raise SystemExit('sessioncheck: tree needs --out FILE')
        return extract_tree(path, options['out'])
    else:
        raise SystemExit(__doc__)
    if reasons:
        for reason in reasons:
            print('SESSIONCHECK %s: FAIL: %s' % (mode, reason))
        return 1
    print('SESSIONCHECK %s: PASS: %s' % (mode, path))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))

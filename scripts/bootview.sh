#!/bin/sh
# Capture and judge the graphical boot view over QMP.
#
#   scripts/bootview.sh capture --socket SOCK --out DIR [--interval SEC]
#                              [--max N] [--stop-file FILE]
#   scripts/bootview.sh check --dir DIR [--drew-frame N] [--splash-only]
#
# capture writes PNG screendumps as DIR/frame-NNNN.png until the stop file
# appears, then records the frame count in DIR/count. bootcheck starts it at
# QEMU launch so the splash is never missed; the marker frame splits pre/post.
# check finds the splash
# panel from the image itself (so a layout change cannot fool it), asserts real
# text plus the wordmark, and asserts the client's red/white window replaced it
# after CLIENT_DREW. --splash-only judges the splash alone, for a rig that ends
# the frame run before any test client maps.

set -eu

MODE=${1:-}
[ -n "$MODE" ] || { sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 1; }
shift

case "$MODE" in
    capture|check) ;;
    *) echo "bootview: unknown mode $MODE" >&2; exit 1 ;;
esac

python3 - "$MODE" "$@" <<'PY'
import json
import os
import shutil
import socket
import sys
import time

PALETTE = {
    'panel': (18, 18, 29),
    'text': (231, 231, 242),
    'dim': (124, 124, 156),
}
PANEL_TOL = 6
TEXT_TOL = 44
TOP_BAND = 0.34
LOWER_BAND = 0.45
WINDOW_ZONE = (100, 300, 100, 500)


def parse_args(argv):
    options = {}
    index = 0
    while index < len(argv):
        key = argv[index]
        if key == '--splash-only':
            options['splash_only'] = '1'
            index += 1
            continue
        if not key.startswith('--') or index + 1 >= len(argv):
            raise SystemExit('bootview: bad argument %s' % key)
        options[key[2:].replace('-', '_')] = argv[index + 1]
        index += 2
    return options


def qmp_connect(path, deadline):
    last = None
    while time.time() < deadline:
        try:
            sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            sock.settimeout(20)
            sock.connect(path)
            stream = sock.makefile('rwb')
            read_message(stream)
            qmp_command(stream, 'qmp_capabilities')
            return stream
        except (OSError, SystemExit) as error:
            last = error
            time.sleep(0.2)
    raise SystemExit('bootview: cannot connect to QMP %s: %s' % (path, last))


def read_message(stream):
    while True:
        line = stream.readline()
        if not line:
            raise SystemExit('bootview: QMP connection closed')
        message = json.loads(line)
        if 'event' not in message:
            return message


def qmp_command(stream, name, arguments=None):
    request = {'execute': name}
    if arguments is not None:
        request['arguments'] = arguments
    stream.write(json.dumps(request).encode() + b'\n')
    stream.flush()
    reply = read_message(stream)
    if 'error' in reply:
        raise SystemExit('bootview: QMP %s failed: %s' % (name, reply['error']))
    return reply.get('return')


def write_count(out, count):
    path = os.path.join(out, 'count')
    with open(path + '.tmp', 'w', encoding='ascii') as handle:
        handle.write('%d\n' % count)
    os.replace(path + '.tmp', path)


def capture(options):
    out = options['out']
    interval = float(options.get('interval', '0.5'))
    limit = int(options.get('max', '240'))
    stop_file = options.get('stop_file', os.path.join(out, 'stop'))
    os.makedirs(out, exist_ok=True)
    if os.path.exists(stop_file):
        os.unlink(stop_file)
    write_count(out, 0)
    stream = qmp_connect(options['socket'], time.time() + 30)
    count = 0
    failures = 0
    while count < limit and not os.path.exists(stop_file):
        target = os.path.join(out, 'frame-%04d.png' % count)
        temp = target + '.tmp.png'
        try:
            qmp_command(stream, 'screendump', {'filename': temp, 'format': 'png'})
            if not os.path.exists(temp):
                raise SystemExit('bootview: QEMU wrote no %s' % temp)
            os.replace(temp, target)
            count += 1
            failures = 0
            write_count(out, count)
        except (OSError, SystemExit) as error:
            failures += 1
            if failures >= 20:
                raise SystemExit('bootview: screendump kept failing: %s' % error)
        time.sleep(interval)
    write_count(out, count)
    print('bootview: captured %d frames in %s' % (count, out))


def load_image(path):
    from PIL import Image
    import numpy as np
    return np.asarray(Image.open(path).convert('RGB')).astype(np.int16)


def near(block, color, tolerance):
    import numpy as np
    return np.abs(block - np.asarray(color, dtype=np.int16)).max(axis=2) <= tolerance


def count_near(block, color, tolerance):
    return int(near(block, color, tolerance).sum())


def find_panel(image):
    mask = near(image, PALETTE['panel'], PANEL_TOL)
    rows = mask.sum(axis=1)
    cols = mask.sum(axis=0)
    widest = int(cols.max()) if cols.size else 0
    tallest = int(rows.max()) if rows.size else 0
    if widest < 0.2 * image.shape[1] or tallest < 0.1 * image.shape[0]:
        return None
    good_rows = [index for index, value in enumerate(rows) if value > 0.5 * tallest]
    good_cols = [index for index, value in enumerate(cols) if value > 0.5 * widest]
    y0, y1 = good_rows[0], good_rows[-1] + 1
    x0, x1 = good_cols[0], good_cols[-1] + 1
    if (x1 - x0) * (y1 - y0) < 0.05 * image.shape[0] * image.shape[1]:
        return None
    return x0, y0, x1, y1


def bright_colors(block):
    import numpy as np
    quantised = ((block // 16) * 16).reshape(-1, 3)
    luma = quantised[:, 0] * 0.2126 + quantised[:, 1] * 0.7152 + quantised[:, 2] * 0.0722
    bright = quantised[luma >= 90]
    if len(bright) == 0:
        return []
    colors, counts = np.unique(bright, axis=0, return_counts=True)
    return [(tuple(int(v) for v in color), int(count))
            for color, count in zip(colors, counts) if count >= 20]


def metrics(path):
    import numpy as np
    image = load_image(path)
    height, width = image.shape[0], image.shape[1]
    result = {
        'path': path,
        'width': width,
        'height': height,
        'panel': None,
        'panel_frac': 0.0,
        'nonbg': 0,
        'text': 0,
        'dim': 0,
        'title_text': 0,
        'tagline_dim': 0,
        'lower_text': 0,
        'colors': [],
        'red': 0,
        'white': 0,
    }
    zone = image[WINDOW_ZONE[0]:WINDOW_ZONE[1], WINDOW_ZONE[2]:WINDOW_ZONE[3]]
    result['red'] = int(((zone[:, :, 0] > 180) & (zone[:, :, 1] < 80) & (zone[:, :, 2] < 80)).sum())
    result['white'] = int(((zone[:, :, 0] > 180) & (zone[:, :, 1] > 180) & (zone[:, :, 2] > 180)).sum())
    panel = find_panel(image)
    if panel is None:
        return result
    x0, y0, x1, y1 = panel
    block = image[y0:y1, x0:x1]
    area = max(1, (x1 - x0) * (y1 - y0))
    panel_bg = count_near(block, PALETTE['panel'], PANEL_TOL)
    top = image[y0:y0 + int((y1 - y0) * TOP_BAND), x0:x1]
    lower = image[y0 + int((y1 - y0) * LOWER_BAND):y1, x0:x1]
    result.update({
        'panel': panel,
        'panel_frac': panel_bg / area,
        'nonbg': int((np.abs(block - np.asarray(PALETTE['panel'], dtype=np.int16)).max(axis=2) > 16).sum()),
        'text': count_near(block, PALETTE['text'], TEXT_TOL),
        'dim': count_near(block, PALETTE['dim'], TEXT_TOL),
        'title_text': count_near(top, PALETTE['text'], TEXT_TOL),
        'tagline_dim': count_near(top, PALETTE['dim'], TEXT_TOL),
        'lower_text': count_near(lower, PALETTE['text'], TEXT_TOL) + count_near(lower, PALETTE['dim'], TEXT_TOL),
        'colors': bright_colors(block),
    })
    return result


def frame_paths(directory):
    names = sorted(name for name in os.listdir(directory)
                   if name.startswith('frame-') and name.endswith('.png'))
    return [os.path.join(directory, name) for name in names]


def describe(prefix, item):
    colors = ', '.join('rgb%s=%d' % (color, count) for color, count in item['colors'][:5])
    panel = 'none' if item['panel'] is None else '%dx%d' % (
        item['panel'][2] - item['panel'][0], item['panel'][3] - item['panel'][1])
    print('%s %s %dx%d panel=%s cover=%.1f%% nonbg=%d text=%d dim=%d title=%d tagline=%d lower=%d red=%d white=%d'
          % (prefix, os.path.basename(item['path']), item['width'], item['height'], panel,
             100 * item['panel_frac'], item['nonbg'], item['text'], item['dim'],
             item['title_text'], item['tagline_dim'], item['lower_text'], item['red'], item['white']))
    if colors:
        print('%s colours: %s' % (prefix, colors))


def check(options):
    directory = options['dir']
    drew_frame = int(options['drew_frame']) if 'drew_frame' in options else None
    splash_only = options.get('splash_only') == '1'
    paths = frame_paths(directory)
    if not paths:
        print('BOOTVIEW FAIL: no screendumps in %s' % directory)
        return 1
    print('bootview: %d frames in %s' % (len(paths), directory))
    results = [metrics(path) for path in paths]
    panels = [item for item in results if item['panel'] is not None]
    reasons = []
    if not panels:
        reasons.append('no screendump shows a splash panel')
        splash = max(results, key=lambda item: item['panel_frac'])
    else:
        splash = max(panels, key=lambda item: (item['title_text'] + item['tagline_dim'] + item['lower_text'],
                                               item['panel_frac']))
    post = results[-1]
    describe('splash:', splash)
    describe('post:', post)
    if splash['panel'] is None:
        reasons.append('the splash panel was never found')
    else:
        if splash['panel_frac'] < 0.5:
            reasons.append('the splash panel is not mostly panel colour (%.1f%%)' % (100 * splash['panel_frac']))
        if splash['nonbg'] < 800:
            reasons.append('the splash panel is nearly blank (non-background pixels=%d)' % splash['nonbg'])
        if splash['title_text'] < 80:
            reasons.append('no wordmark glyphs in the top band (text pixels=%d)' % splash['title_text'])
        if splash['tagline_dim'] < 10:
            reasons.append('no tagline glyphs under the wordmark (dim pixels=%d)' % splash['tagline_dim'])
        if splash['lower_text'] < 50:
            reasons.append('no status/console text in the lower band (text pixels=%d)' % splash['lower_text'])
        if len(splash['colors']) < 2:
            reasons.append('fewer than two distinct bright text colours (%d)' % len(splash['colors']))
    if drew_frame is not None and len(results) - 1 < drew_frame:
        reasons.append('capture stopped before any frame after CLIENT_DREW')
    if not splash_only:
        if post['red'] < 1000:
            reasons.append('client window is not red after CLIENT_DREW (red=%d)' % post['red'])
        if post['white'] < 10:
            reasons.append('client window has no white text after CLIENT_DREW (white=%d)' % post['white'])
        if post['panel'] is not None and post['panel_frac'] >= 0.05:
            reasons.append('splash panel is still on screen after CLIENT_DREW (%.1f%%)' % (100 * post['panel_frac']))
    best = os.path.join(directory, 'splash-best.png')
    last = os.path.join(directory, 'post-client.png')
    shutil.copyfile(splash['path'], best)
    if not splash_only:
        shutil.copyfile(post['path'], last)
    print('bootview: splash frame -> %s' % best)
    if not splash_only:
        print('bootview: post frame   -> %s' % last)
    if reasons:
        for reason in reasons:
            print('BOOTVIEW FAIL: %s' % reason)
        return 1
    if splash_only:
        print('BOOTVIEW PASS: the splash shows the wordmark, console/status text and >=2 text colours')
        return 0
    print('BOOTVIEW PASS: the splash shows the wordmark, console/status text and >=2 text colours; '
          'the red/white client window is on screen after CLIENT_DREW')
    return 0


def main(argv):
    mode = argv[0]
    options = parse_args(argv[1:])
    if mode == 'capture':
        if 'socket' not in options or 'out' not in options:
            raise SystemExit('bootview: capture needs --socket and --out')
        capture(options)
        return 0
    if 'dir' not in options:
        raise SystemExit('bootview: check needs --dir')
    return check(options)


sys.exit(main(sys.argv[1:]))
PY

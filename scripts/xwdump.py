#!/usr/bin/env python3
"""Dump a rectangle of a dominux drawable as PPM via GetImage (ZPixmap).

usage: xwdump.py --socket /tmp/.X11-unix/X44 --out /tmp/root.ppm
                  [--window ID] [--x X] [--y Y] [--width W] [--height H]
                  [--histogram]

Without --window the root window is dumped.
"""

import argparse
import socket
import struct
import sys
from collections import Counter


def pad4(data):
    return data + b'\x00' * ((4 - len(data) % 4) % 4)


class Client:
    def __init__(self, path):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(10)
        self.sock.connect(path)
        self.sequence = 0
        self.root = None
        self.root_width = 0
        self.root_height = 0
        self.setup()

    def read(self, count):
        data = b''
        while len(data) < count:
            chunk = self.sock.recv(count - len(data))
            if not chunk:
                raise SystemExit('xwdump: connection closed')
            data += chunk
        return data

    def setup(self):
        body = struct.pack('<HHHHH', 11, 0, 0, 0, 0)
        self.sock.sendall(b'l' + b'\x00' + body)
        head = self.read(8)
        if head[0] != 1:
            raise SystemExit('xwdump: setup failed: %r' % head)
        extra = struct.unpack('<H', head[6:8])[0] * 4
        reply = self.read(extra)
        vendor_len = struct.unpack('<H', reply[16:18])[0]
        formats = reply[21]
        vendor_padded = vendor_len + ((4 - vendor_len % 4) % 4)
        screen = 32 + vendor_padded + 8 * formats
        self.root = struct.unpack('<I', reply[screen:screen + 4])[0]
        self.root_width = struct.unpack('<H', reply[screen + 20:screen + 22])[0]
        self.root_height = struct.unpack('<H', reply[screen + 22:screen + 24])[0]

    def get_image(self, drawable, x, y, width, height):
        body = struct.pack('<BBHIHHHHI', 73, 2, 5, drawable, x, y, width, height, 0xffffffff)
        self.sock.sendall(body)
        self.sequence += 1
        head = self.read(32)
        kind = head[0]
        if kind != 1:
            code = head[1]
            raise SystemExit('xwdump: GetImage error code=%d' % code)
        depth = head[1]
        extra = struct.unpack('<I', head[4:8])[0]
        data = self.read(extra * 4) if extra else b''
        return depth, data


def to_ppm(width, height, depth, data):
    line = ((width * (32 if depth > 16 else depth) + 31) // 32) * 4
    pixels = bytearray()
    for row in range(height):
        base = row * line
        for column in range(width):
            if depth > 16:
                offset = base + column * 4
                blue, green, red = data[offset], data[offset + 1], data[offset + 2]
            else:
                value = data[base + column // 8]
                on = (value >> (7 - (column % 8))) & 1
                red = green = blue = 255 if on else 0
            pixels += bytes((red, green, blue))
    return bytes(pixels)


def main(argv):
    parser = argparse.ArgumentParser()
    parser.add_argument('--socket', default='/tmp/.X11-unix/X44')
    parser.add_argument('--out', default='image.ppm')
    parser.add_argument('--window', type=lambda text: int(text, 0), default=None)
    parser.add_argument('--x', type=int, default=0)
    parser.add_argument('--y', type=int, default=0)
    parser.add_argument('--width', type=int, default=0)
    parser.add_argument('--height', type=int, default=0)
    parser.add_argument('--histogram', action='store_true')
    args = parser.parse_args(argv[1:])

    client = Client(args.socket)
    drawable = client.root if args.window is None else args.window
    width = args.width or client.root_width
    height = args.height or client.root_height
    depth, data = client.get_image(drawable, args.x, args.y, width, height)
    pixels = to_ppm(width, height, depth, data)
    with open(args.out, 'wb') as handle:
        handle.write(b'P6\n%d %d\n255\n' % (width, height))
        handle.write(pixels)

    colors = Counter(tuple(pixels[i:i + 3]) for i in range(0, len(pixels), 3))
    print('drawable=0x%x depth=%d %dx%d -> %s' % (drawable, depth, width, height, args.out))
    print('distinct colours: %d' % len(colors))
    for color, count in colors.most_common(8):
        print('  #%02x%02x%02x %d' % (color[0], color[1], color[2], count))
    if args.histogram:
        for color, count in sorted(colors.items()):
            print('  #%02x%02x%02x %d' % (color[0], color[1], color[2], count))


if __name__ == '__main__':
    main(sys.argv)

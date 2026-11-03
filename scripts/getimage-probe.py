#!/usr/bin/env python3
"""Issue one full-screen GetImage against a live X server and read the reply.

Reproduces the multi-megabyte one-shot reply that a screenshot or capture client
puts on the wire; use it to attribute `flush.client` timings in `dominux.log`.
"""

import socket
import struct
import sys

SETUP = struct.pack('<BxHHHH2x', 0x6c, 11, 0, 0, 0)
GET_IMAGE = 73
ZPIXMAP = 2
ALL_PLANES = 0xffffffff


def read_exact(sock, count):
    data = b''
    while len(data) < count:
        chunk = sock.recv(count - len(data))
        if not chunk:
            raise EOFError('short read')
        data += chunk
    return data


def root_window(body):
    vendor_len = struct.unpack('<H', body[16:18])[0]
    offset = 32 + ((vendor_len + 3) & ~3) + body[21] * 8
    return struct.unpack('<I', body[offset:offset + 4])[0]


def connect(display):
    sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    sock.connect('/tmp/.X11-unix/X%d' % display)
    sock.sendall(SETUP)
    head = read_exact(sock, 8)
    status, _, _, _, length = struct.unpack('<BBHHH', head)
    if status != 1:
        raise RuntimeError('setup failed with status %d' % status)
    body = read_exact(sock, length * 4)
    return sock, root_window(body)


def get_image(sock, root, width, height):
    header = struct.pack('<BBH', GET_IMAGE, ZPIXMAP, 5)
    body = struct.pack('<IHHHHI', root, 0, 0, width, height, ALL_PLANES)
    sock.sendall(header + body)
    reply = read_exact(sock, 32)
    extra = struct.unpack('<I', reply[4:8])[0] * 4
    read_exact(sock, extra)
    return 32 + extra


def main(display, width, height):
    sock, root = connect(display)
    total = get_image(sock, root, width, height)
    print('root=0x%x reply=%d bytes' % (root, total))
    sock.close()


if __name__ == '__main__':
    main(int(sys.argv[1]), int(sys.argv[2]), int(sys.argv[3]))

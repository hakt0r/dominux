#!/usr/bin/env python3
"""Probe one extension request against a dominux socket and hex-dump the reply.

usage: glxprobe.py SOCKET EXTENSION MINOR [U32 ...]
"""

import socket
import struct
import sys


def pad4(data):
    return data + b'\x00' * ((4 - len(data) % 4) % 4)


def main(argv):
    path, extension, minor = argv[1], argv[2].encode(), int(argv[3])
    body = b''.join(struct.pack('<I', int(value, 0)) for value in argv[4:])
    sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    sock.settimeout(5)
    sock.connect(path)
    sock.sendall(b'l\x00' + struct.pack('<HHHHH', 11, 0, 0, 0, 0))
    head = sock.recv(8)
    length = struct.unpack('<H', head[6:8])[0] * 4
    data = b''
    while len(data) < length:
        data += sock.recv(length - len(data))

    def call(opcode, second, payload):
        words = 1 + len(payload) // 4
        sock.sendall(struct.pack('<BBH', opcode, second, words) + payload)

    def reply(label):
        header = sock.recv(32)
        kind, second, seq, extra = struct.unpack('<BBHI', header[:8])
        payload = b''
        while len(payload) < extra * 4:
            payload += sock.recv(extra * 4 - len(payload))
        print('%-20s type=%d data=%d seq=%d extra=%d total=%d' % (
            label, kind, second, seq, extra * 4, 32 + len(payload)))
        print('  ', (header + payload).hex())
        return second, header + payload

    call(98, 0, pad4(struct.pack('<HH', len(extension), 0) + extension))
    _, payload = reply('QueryExtension')
    major = payload[9]
    print('major', major)
    call(major, minor, body)
    reply('request %d.%d' % (major, minor))


if __name__ == '__main__':
    main(sys.argv)

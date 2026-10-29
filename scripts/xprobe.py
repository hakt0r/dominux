#!/usr/bin/env python3
"""Send individual X11 core requests to a dominux socket and dump the answers.

usage: xprobe.py SOCKET [request ...]

Requests: setup, query-extension NAME, get-window-attributes WIN,
get-geometry WIN, query-tree WIN, get-property WIN ATOM, list-extensions,
intern-atom NAME, get-input-focus, query-pointer, list-input-devices, all.

Every reply is printed with its declared length, the bytes actually read and a
hex dump, so a client-visible mismatch is obvious.
"""

import socket
import struct
import sys

CORE = {
    'get-window-attributes': 3,
    'get-geometry': 14,
    'query-tree': 15,
    'intern-atom': 16,
    'get-property': 20,
    'get-input-focus': 43,
    'query-pointer': 38,
    'list-extensions': 99,
    'query-extension': 98,
}


def pad4(data):
    return data + b'\x00' * ((4 - len(data) % 4) % 4)


def request(opcode, data, body):
    words = 1 + len(body) // 4
    return struct.pack('<BBH', opcode, data, words) + body


def u32(value):
    return struct.pack('<I', value)


def u16(value):
    return struct.pack('<H', value)


class Client:
    def __init__(self, path):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(5)
        self.sock.connect(path)
        self.sequence = 0
        self.root = None
        self.setup()

    def read(self, count):
        data = b''
        while len(data) < count:
            chunk = self.sock.recv(count - len(data))
            if not chunk:
                raise SystemExit('xprobe: connection closed')
            data += chunk
        return data

    def setup(self):
        name = b''
        body = struct.pack('<HHHHH', 11, 0, len(name), 0, 0) + pad4(name)
        self.sock.sendall(b'l' + b'\x00' + body)
        head = self.read(8)
        if head[0] != 1:
            raise SystemExit('xprobe: setup failed: %r' % head)
        extra = struct.unpack('<H', head[6:8])[0] * 4
        reply = self.read(extra)
        vendor_len = struct.unpack('<H', reply[16:18])[0]
        formats = reply[21]
        vendor_padded = vendor_len + ((4 - vendor_len % 4) % 4)
        screen = 32 + vendor_padded + 8 * formats
        self.root = struct.unpack('<I', reply[screen:screen + 4])[0]
        screens = reply[20]
        print('setup: vendor=%r screens=%d root=0x%x' % (
            reply[32:32 + vendor_len], screens, self.root))
        return reply

    def send(self, opcode, data, body):
        self.sock.sendall(request(opcode, data, body))
        self.sequence += 1
        return self.sequence

    def answer(self, label):
        head = self.read(32)
        kind, data, seq, extra = struct.unpack('<BBHI', head[:8])
        payload = self.read(extra * 4) if extra else b''
        if kind == 0:
            code = head[1]
            bad = struct.unpack('<I', head[4:8])[0]
            print('%-24s ERROR code=%d bad=0x%x seq=%d' % (label, code, bad, seq))
            return None
        print('%-24s reply data=%d seq=%d bytes=%d' % (label, data, seq, extra * 4))
        print('    head %s' % head.hex())
        if payload:
            print('    body %s' % payload[:400].hex())
        return payload


def main(argv):
    if len(argv) < 2:
        raise SystemExit(__doc__)
    client = Client(argv[1])
    root = client.root
    for name in argv[2:] or ['query-extension', 'get-window-attributes']:
        if name == 'setup':
            continue
        if name == 'all':
            names = ['query-extension', 'get-window-attributes', 'get-geometry', 'query-tree',
                     'get-input-focus', 'query-pointer', 'list-extensions', 'list-input-devices']
            for item in names:
                run(client, root, item, [])
            continue
        parts = name.split('/')
        run(client, root, parts[0], parts[1:])


def run(client, root, name, args):
    if name == 'query-extension':
        target = args[0] if args else 'BIG-REQUESTS'
        body = pad4(u16(len(target)) + u16(0) + target.encode())
        client.send(CORE['query-extension'], 0, body)
        client.answer('query-extension %s' % target)
    elif name == 'list-extensions':
        client.send(CORE['list-extensions'], 0, b'')
        client.answer('list-extensions')
    elif name == 'query-device':
        target = b'XInputExtension'
        body = pad4(u16(len(target)) + u16(0) + target)
        client.send(CORE['query-extension'], 0, body)
        head = client.read(32)
        extra = struct.unpack('<I', head[4:8])[0]
        if extra:
            client.read(extra * 4)
        major = head[9]
        client.send(major, 48, u16(0) + u16(0))
        payload = client.answer('query-device')
        if payload:
            print('    device names at %d %d %d %d' % (
                payload.find(b'Virtual core pointer'), payload.find(b'Virtual core keyboard'),
                payload.find(b'dominux evdev pointer'), payload.find(b'dominux evdev keyboard')))
    elif name == 'list-input-devices':
        target = b'XInputExtension'
        body = pad4(u16(len(target)) + u16(0) + target)
        client.send(CORE['query-extension'], 0, body)
        head = client.read(32)
        extra = struct.unpack('<I', head[4:8])[0]
        if extra:
            client.read(extra * 4)
        major = head[9]
        client.send(major, 2, b'')
        payload = client.answer('list-input-devices')
        if payload:
            print('    names at %d %d %d %d' % (
                payload.find(b'Virtual core pointer'), payload.find(b'Virtual core keyboard'),
                payload.find(b'dominux evdev pointer'), payload.find(b'dominux evdev keyboard')))
    elif name == 'get-window-attributes':
        client.send(CORE['get-window-attributes'], 0, u32(root))
        client.answer('get-window-attributes')
    elif name == 'get-geometry':
        client.send(CORE['get-geometry'], 0, u32(root))
        client.answer('get-geometry')
    elif name == 'query-tree':
        client.send(CORE['query-tree'], 0, u32(root))
        client.answer('query-tree')
    elif name == 'get-input-focus':
        client.send(CORE['get-input-focus'], 0, b'')
        client.answer('get-input-focus')
    elif name == 'query-pointer':
        client.send(CORE['query-pointer'], 0, u32(root))
        client.answer('query-pointer')
    elif name == 'intern-atom':
        target = (args[0] if args else '_NET_WM_NAME').encode()
        client.send(CORE['intern-atom'], 1, pad4(u16(len(target)) + u16(0) + target))
        client.answer('intern-atom %s' % target.decode())
    elif name == 'get-property':
        target = (args[0] if args else '_NET_SUPPORTED').encode()
        client.send(16, 0, pad4(u16(len(target)) + u16(0) + target))
        atom = client.answer('intern-atom helper')
        value = struct.unpack('<I', atom[:4])[0] if atom else 0
        client.send(CORE['get-property'], 0, struct.pack('<III', root, value, 0) + b'\x00' * 12)
        client.answer('get-property')
    else:
        raise SystemExit('xprobe: unknown request %s' % name)


if __name__ == '__main__':
    main(sys.argv)

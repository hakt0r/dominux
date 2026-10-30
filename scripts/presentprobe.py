#!/usr/bin/env python3
"""Verify PRESENT ConfigureNotify field-by-field against a dominux socket.

usage: presentprobe.py [SOCKET]

The target window lives inside a container placed away from the root origin,
so the event's x/y distinguish the parent-relative values Xorg reports from
absolute screen coordinates.
"""

import socket
import struct
import sys
import time

GENERIC_EVENT = 35
QUERY_EXTENSION = 98
GET_INPUT_FOCUS = 43
CREATE_WINDOW = 1
CONFIGURE_WINDOW = 12
MAP_WINDOW = 8
INPUT_OUTPUT = 1
CONFIGURE_X = 1
CONFIGURE_Y = 2
CONFIGURE_WIDTH = 4
CONFIGURE_HEIGHT = 8
SELECT_CONFIGURE = 1
SELECT_COMPLETE = 2
CONTAINER_X = 50
CONTAINER_Y = 60


def pad4(data):
    return data + b'\x00' * ((4 - len(data) % 4) % 4)


def u16(data, offset):
    return struct.unpack_from('<H', data, offset)[0]


def u32(data, offset):
    return struct.unpack_from('<I', data, offset)[0]


class Client:
    def __init__(self, path):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(5)
        self.sock.connect(path)
        self.sequence = 0
        self.setup()

    def read(self, count):
        data = b''
        while len(data) < count:
            chunk = self.sock.recv(count - len(data))
            if not chunk:
                raise EOFError('server closed the connection')
            data += chunk
        return data

    def setup(self):
        self.sock.sendall(b'l\x00' + struct.pack('<HHHHH', 11, 0, 0, 0, 0))
        prefix = self.read(8)
        if prefix[0] != 1:
            raise SystemExit('setup failed: %r' % (prefix,))
        total = 8 + u16(prefix, 6) * 4
        reply = prefix + self.read(total - 8)
        vendor = u16(reply, 24)
        after = 40 + vendor + ((4 - vendor % 4) % 4)
        self.base = u32(reply, 12)
        self.root = u32(reply, after + reply[29] * 8)
        if self.root == 0:
            raise SystemExit('setup advertises no root window')

    def send(self, opcode, data, body=b''):
        body = pad4(body)
        self.sequence = (self.sequence + 1) & 0xffff
        self.sock.sendall(struct.pack('<BBH', opcode, data, 1 + len(body) // 4) + body)
        return self.sequence

    def packet(self):
        head = self.read(32)
        kind, second, sequence, extra = struct.unpack('<BBHI', head[:8])
        if kind not in (1, GENERIC_EVENT):
            return kind, second, sequence, head
        tail = self.read(extra * 4) if extra else b''
        return kind, second, sequence, head + tail

    def query_extension(self, name):
        body = struct.pack('<HH', len(name), 0) + name
        self.send(QUERY_EXTENSION, 0, body)
        kind, _, _, packet = self.packet()
        if kind != 1 or packet[8] != 1:
            raise SystemExit('QueryExtension(%s) failed: %r' % (name.decode(), packet.hex()))
        return packet[9]

    def query_version(self, major):
        self.send(major, 0, struct.pack('<II', 1, 4))
        kind, _, _, packet = self.packet()
        if kind != 1:
            raise SystemExit('QueryVersion failed: %r' % (packet.hex(),))
        return struct.unpack('<II', packet[8:16])

    def create_window(self, wid, parent, x, y, width, height, depth=24):
        body = struct.pack('<IIhhHHHHII', wid, parent, x, y, width, height, 0, INPUT_OUTPUT, 0, 0)
        self.send(CREATE_WINDOW, depth, body)

    def map_window(self, wid):
        self.send(MAP_WINDOW, 0, struct.pack('<I', wid))

    def configure_window(self, wid, mask, values):
        body = struct.pack('<IHH', wid, mask, 0)
        body += b''.join(struct.pack('<I', value & 0xffffffff) for value in values)
        return self.send(CONFIGURE_WINDOW, 0, body)

    def select_present(self, major, eid, wid, mask):
        self.send(major, 3, struct.pack('<III', eid, wid, mask))

    def expect_silent(self, label):
        sequence = self.send(GET_INPUT_FOCUS, 0)
        kind, _, reply_sequence, packet = self.packet()
        if kind != 1 or reply_sequence != sequence:
            raise SystemExit('%s: unexpected packet %s' % (label, packet.hex()))
        print('  %-28s silent' % label)


def expect(actual, wanted, label):
    if actual != wanted:
        raise AssertionError('%s: got %r, wanted %r' % (label, actual, wanted))
    print('  %-16s %r' % (label, actual))


def check_event(packet, major, eid, wid, x, y, width, height, sequence):
    if len(packet) != 40:
        raise SystemExit('event is %d bytes, wanted 40: %r' % (len(packet), packet.hex()))
    print('  hex %s' % packet.hex())
    expect(packet[0], GENERIC_EVENT, 'type')
    expect(packet[1], major, 'extension')
    expect(u16(packet, 2), sequence, 'sequence')
    expect(u32(packet, 4), 2, 'length')
    expect(u16(packet, 8), 0, 'evtype')
    expect(u16(packet, 10), 0, 'pad')
    expect(u32(packet, 12), eid, 'eid')
    expect(u32(packet, 16), wid, 'window')
    expect(struct.unpack_from('<h', packet, 20)[0], x, 'x')
    expect(struct.unpack_from('<h', packet, 22)[0], y, 'y')
    expect(u16(packet, 24), width, 'width')
    expect(u16(packet, 26), height, 'height')
    expect(struct.unpack_from('<h', packet, 28)[0], 0, 'off_x')
    expect(struct.unpack_from('<h', packet, 30)[0], 0, 'off_y')
    expect(u16(packet, 32), width, 'pixmap_width')
    expect(u16(packet, 34), height, 'pixmap_height')
    expect(u32(packet, 36), 0, 'pixmap_flags')


def main(argv):
    path = argv[1] if len(argv) > 1 else '/tmp/.X11-unix/X123'
    main_client = Client(path)
    print('id-base 0x%08x root 0x%08x' % (main_client.base, main_client.root))
    major = main_client.query_extension(b'PRESENT')
    print('PRESENT major', major)
    expect(main_client.query_version(major), (1, 4), 'version')

    base = main_client.base
    container = base | 0x200000
    target = base | 0x200001
    spare = base | 0x200002
    eid = base | 0x200003
    eid_complete = base | 0x200004

    main_client.create_window(container, main_client.root, CONTAINER_X, CONTAINER_Y, 200, 150)
    main_client.create_window(target, container, 0, 0, 100, 80)
    main_client.create_window(spare, main_client.root, 0, 0, 50, 40)
    main_client.map_window(target)
    main_client.select_present(major, eid, target, SELECT_CONFIGURE)
    main_client.select_present(major, eid_complete, target, SELECT_COMPLETE)
    main_client.expect_silent('setup')

    sequence = main_client.configure_window(target, CONFIGURE_X | CONFIGURE_Y | CONFIGURE_WIDTH | CONFIGURE_HEIGHT,
                                            [7, 9, 140, 90])
    kind, _, _, packet = main_client.packet()
    if kind != GENERIC_EVENT:
        raise SystemExit('expected ConfigureNotify, got %r' % (packet.hex(),))
    print('ConfigureNotify (absolute would be x=%d y=%d)' % (CONTAINER_X + 7, CONTAINER_Y + 9))
    check_event(packet, major, eid, target, 7, 9, 140, 90, sequence)
    main_client.expect_silent('CompleteNotify-only selector')

    main_client.configure_window(spare, CONFIGURE_X | CONFIGURE_Y, [5, 6])
    main_client.expect_silent('another window')

    main_client.configure_window(target, CONFIGURE_WIDTH | CONFIGURE_HEIGHT, [140, 90])
    main_client.expect_silent('no-op ConfigureWindow')

    dead = Client(path)
    dead_major = dead.query_extension(b'PRESENT')
    dead.select_present(dead_major, dead.base | 0x200005, target, SELECT_CONFIGURE)
    dead.expect_silent('dead selector setup')
    dead.sock.close()
    time.sleep(0.3)

    sequence = main_client.configure_window(target, CONFIGURE_X | CONFIGURE_Y | CONFIGURE_WIDTH | CONFIGURE_HEIGHT,
                                            [8, 10, 150, 95])
    kind, _, _, packet = main_client.packet()
    if kind != GENERIC_EVENT:
        raise SystemExit('server lost the event after a disconnect: %r' % (packet.hex(),))
    check_event(packet, major, eid, target, 8, 10, 150, 95, sequence)
    main_client.expect_silent('after a disconnected selector')
    print('ok')


if __name__ == '__main__':
    main(sys.argv)

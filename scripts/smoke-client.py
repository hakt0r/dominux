#!/usr/bin/env python3
"""Minimal X11 client for the dominux smoke test. Stdlib only."""

import socket
import struct
import sys

TIMEOUT = 5.0
HEADER = 32
NO_OPERATION = 127
PIXMAP_FORMAT_SIZES = (8, 4)


def fail(message):
    sys.stderr.write("smoke-client: %s\n" % message)
    sys.exit(1)


def u8(data, offset):
    return data[offset]


def u16(data, offset):
    return struct.unpack_from("<H", data, offset)[0]


def u32(data, offset):
    return struct.unpack_from("<I", data, offset)[0]


class Connection(object):
    def __init__(self, path):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(TIMEOUT)
        try:
            self.sock.connect(path)
        except OSError as error:
            fail("cannot connect to %s: %s" % (path, error))
        self.reading = b""

    def send(self, data):
        try:
            self.sock.sendall(data)
        except OSError as error:
            fail("send failed: %s" % (error,))

    def read(self, count):
        while len(self.reading) < count:
            try:
                chunk = self.sock.recv(count - len(self.reading))
            except socket.timeout:
                fail("timed out after %gs waiting for %d bytes" % (TIMEOUT, count - len(self.reading)))
            except OSError as error:
                fail("receive failed: %s" % (error,))
            if chunk == b"":
                fail("server closed the connection with %d of %d bytes pending" % (len(self.reading), count))
            self.reading += chunk
        taken = self.reading[:count]
        self.reading = self.reading[count:]
        return taken

    def request(self, opcode, data, body=b""):
        body += b"\0" * ((4 - (len(body) % 4)) % 4)
        words = (4 + len(body)) // 4
        self.send(struct.pack("<BBH", opcode, data, words) + body)

    def reply(self, what):
        header = self.read(HEADER)
        if header[0] == 0:
            fail(
                "%s: server returned error %d (sequence %d)"
                % (what, u8(header, 1), u16(header, 2))
            )
        if header[0] != 1:
            fail("%s: reply byte 0 is %d, expected 1" % (what, header[0]))
        extra = u32(header, 4) * 4
        payload = self.read(extra) if extra else b""
        return header, payload


def padding(length):
    return (4 - (length % 4)) % 4


def auth_length(argv, index):
    if len(argv) <= index:
        return 0
    text = argv[index]
    if not text.isdigit():
        fail("auth length argument %d is not a non-negative integer: %r" % (index, text))
    value = int(text)
    if value > 65535:
        fail("auth length argument %d exceeds 65535: %d" % (index, value))
    return value


def send_setup(conn, name_length, data_length):
    name = b"\0" * name_length
    data = b"\0" * data_length
    request = struct.pack("<BBHHHH", ord("l"), 0, 11, 0, name_length, data_length)
    request += b"\0\0"
    request += name + b"\0" * padding(name_length)
    request += data + b"\0" * padding(data_length)
    conn.send(request)


def read_setup(conn):
    prefix = conn.read(8)
    if prefix[0] != 1:
        fail("setup failed: byte 0 is %d, expected 1" % prefix[0])
    if u16(prefix, 2) != 11 or u16(prefix, 4) != 0:
        fail("setup version is %d.%d, expected 11.0" % (u16(prefix, 2), u16(prefix, 4)))
    words = u16(prefix, 6)
    total = 8 + words * 4
    if total < 32:
        fail("setup reply is %d bytes, shorter than the 32-byte minimum" % total)
    return prefix + conn.read(total - 8)


def screen_start(reply, after, formats):
    for size in PIXMAP_FORMAT_SIZES:
        offset = after + 14 + formats * size
        if offset + 40 <= len(reply) and u32(reply, offset) != 0:
            return offset
    fail("setup reply has no readable screen block for pixmap-format sizes %r" % (PIXMAP_FORMAT_SIZES,))


def parse_setup(reply):
    vendor_length = u16(reply, 24)
    vendor_start = 40
    vendor_end = vendor_start + vendor_length
    if vendor_end > len(reply):
        fail("setup vendor string runs past the reply (%d > %d)" % (vendor_end, len(reply)))
    vendor = reply[vendor_start:vendor_end].decode("latin-1")
    after = vendor_start + vendor_length + padding(vendor_length)
    max_request = u16(reply, 26)
    screens = u8(reply, 28)
    formats = u8(reply, 29)
    screen = after + formats * 8 if screens > 0 else 0
    root = u32(reply, screen) if screens > 0 else 0
    return {
        "release": u32(reply, 8),
        "id_base": u32(reply, 12),
        "id_mask": u32(reply, 16),
        "vendor": vendor,
        "screens": screens,
        "max_request": max_request,
        "root": root,
    }


def intern_atom(conn, name):
    encoded = name.encode("latin-1")
    body = struct.pack("<H", len(encoded)) + b"\0\0" + encoded
    conn.request(16, 0, body)
    _, payload = conn.reply("InternAtom(%s)" % name)
    if len(payload) < 4:
        fail("InternAtom(%s): reply payload is %d bytes, expected at least 4" % (name, len(payload)))
    return u32(payload, 0)


def get_geometry(conn, drawable):
    conn.request(14, 0, struct.pack("<I", drawable))
    _, payload = conn.reply("GetGeometry")
    if len(payload) < 18:
        fail("GetGeometry: reply payload is %d bytes, expected at least 18" % len(payload))
    return {
        "root": u32(payload, 4),
        "width": u16(payload, 12),
        "height": u16(payload, 14),
    }


def query_extension(conn, name):
    encoded = name.encode("latin-1")
    body = struct.pack("<H", len(encoded)) + b"\0\0" + encoded
    conn.request(98, 0, body)
    _, payload = conn.reply("QueryExtension(%s)" % name)
    if len(payload) < 4:
        fail("QueryExtension(%s): reply payload is %d bytes, expected at least 4" % (name, len(payload)))
    return {
        "present": u8(payload, 0),
        "major": u8(payload, 1),
        "first_event": u8(payload, 2),
        "first_error": u8(payload, 3),
    }


def enable_big_requests(conn, major):
    conn.request(major, 0)
    _, payload = conn.reply("BIG-REQUESTS Enable")
    if len(payload) < 4:
        fail("BIG-REQUESTS Enable: reply payload is %d bytes, expected at least 4" % len(payload))
    return u32(payload, 0)


def main(argv):
    if len(argv) < 2:
        fail("usage: smoke-client.py PATH [AUTH-NAME-LENGTH [AUTH-DATA-LENGTH]]")
    path = argv[1]
    name_length = auth_length(argv, 2)
    data_length = auth_length(argv, 3)

    conn = Connection(path)
    send_setup(conn, name_length, data_length)
    setup = parse_setup(read_setup(conn))
    print("id-base=0x%08x id-mask=0x%08x vendor=%r screens=%d"
          % (setup["id_base"], setup["id_mask"], setup["vendor"], setup["screens"]))
    print("max-request-length=%d root=0x%08x" % (setup["max_request"], setup["root"]))
    if setup["screens"] == 0:
        fail("setup reply advertises no screens")
    if setup["root"] == 0:
        fail("setup screen root is 0")

    atom = intern_atom(conn, "WM_NAME")
    if atom == 0:
        fail("InternAtom(WM_NAME) returned atom 0")
    print("WM_NAME atom=%d" % atom)

    geometry = get_geometry(conn, setup["root"])
    if geometry["root"] != setup["root"]:
        fail("GetGeometry(root) reports root 0x%08x, expected 0x%08x"
             % (geometry["root"], setup["root"]))
    print("root geometry=%dx%d" % (geometry["width"], geometry["height"]))

    extension = query_extension(conn, "BIG-REQUESTS")
    if extension["present"] != 1:
        fail("QueryExtension(BIG-REQUESTS): present is %d, expected 1" % extension["present"])
    print("BIG-REQUESTS present=%d major=%d first-event=%d first-error=%d"
          % (extension["present"], extension["major"],
             extension["first_event"], extension["first_error"]))

    maximum = enable_big_requests(conn, extension["major"])
    if maximum < 65536:
        fail("BIG-REQUESTS Enable returned maximum request length %d, expected at least 65536"
             % maximum)
    print("BIG-REQUESTS maximum-request-length=%d" % maximum)

    conn.request(NO_OPERATION, 0)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

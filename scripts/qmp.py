#!/usr/bin/env python3
"""Minimal QMP client for driving a dominux guest from the host.

usage: qmp.py SOCKET screendump FILE
       qmp.py SOCKET move X Y
       qmp.py SOCKET button left|middle|right up|down
       qmp.py SOCKET key NAME            (qcode, e.g. ret, a, shift)
       qmp.py SOCKET chord NAME...       (hold the modifiers, tap the last)
       qmp.py SOCKET plug USBINDEX VENDOR PRODUCT
       qmp.py SOCKET hmp COMMAND
       qmp.py SOCKET query NAME          (prints JSON reply)
"""

import json
import socket
import sys


class Qmp:
    def __init__(self, path):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(20)
        self.sock.connect(path)
        self.stream = self.sock.makefile('rwb')
        self.read()
        self.command('qmp_capabilities')

    def read(self):
        while True:
            line = self.stream.readline()
            if not line:
                raise SystemExit('qmp: connection closed')
            message = json.loads(line)
            if 'event' in message:
                continue
            return message

    def command(self, name, arguments=None):
        request = {'execute': name}
        if arguments is not None:
            request['arguments'] = arguments
        self.stream.write(json.dumps(request).encode() + b'\n')
        self.stream.flush()
        reply = self.read()
        if 'error' in reply:
            raise SystemExit('qmp: %s failed: %s' % (name, reply['error']))
        return reply.get('return')


def axis(value):
    return {'type': 'abs', 'data': {'axis': value[0], 'value': value[1]}}


def buttons(name):
    return {'left': 'left', 'middle': 'middle', 'right': 'right'}.get(name, 'left')


def main(argv):
    if len(argv) < 3:
        raise SystemExit(__doc__)
    socket_path, action, rest = argv[1], argv[2], argv[3:]
    qmp = Qmp(socket_path)
    if action == 'screendump':
        arguments = {'filename': rest[0]}
        if rest[0].endswith('.png'):
            arguments['format'] = 'png'
        qmp.command('screendump', arguments)
    elif action == 'move':
        events = [axis(('x', int(rest[0]))), axis(('y', int(rest[1])))]
        qmp.command('input-send-event', {'events': events})
    elif action == 'button':
        down = rest[1] != 'up'
        events = [{'type': 'btn', 'data': {'down': down, 'button': buttons(rest[0])}}]
        qmp.command('input-send-event', {'events': events})
    elif action == 'key':
        events = [
            {'type': 'key', 'data': {'down': True, 'key': {'type': 'qcode', 'data': rest[0]}}},
            {'type': 'key', 'data': {'down': False, 'key': {'type': 'qcode', 'data': rest[0]}}},
        ]
        qmp.command('input-send-event', {'events': events})
    elif action == 'chord':
        # `chord meta_l d`: press the modifiers, tap the last key, release all.
        events = [{'type': 'key', 'data': {'down': True, 'key': {'type': 'qcode', 'data': key}}}
                  for key in rest]
        events += [{'type': 'key', 'data': {'down': False, 'key': {'type': 'qcode', 'data': key}}}
                   for key in reversed(rest)]
        qmp.command('input-send-event', {'events': events})
    elif action == 'plug':
        qmp.command('device_add', {
            'driver': 'usb-host', 'bus': 'xhci.0', 'port': rest[0],
            'vendorid': int(rest[1], 0), 'productid': int(rest[2], 0),
        })
    elif action == 'hmp':
        print(qmp.command('human-monitor-command', {'command-line': ' '.join(rest)}))
    elif action == 'query':
        print(json.dumps(qmp.command('query-' + rest[0]), indent=2, sort_keys=True))
    else:
        raise SystemExit('qmp: unknown action %s' % action)


if __name__ == '__main__':
    main(sys.argv)

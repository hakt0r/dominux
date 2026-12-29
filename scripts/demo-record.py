#!/usr/bin/env python3
"""Record the dominux boot-to-neofetch demo over a single persistent QMP link.

usage: demo-record.py [--fps 12] [--out DIR] [--width 800] [--height 600]
                      [--cpus 8] [--memory 8192]

Boots the staged VM (kernel/out/bzImage, dist/initramfs-session.cpio.gz,
dist/dominux.img) with virtio-gpu xres/yres pinned to the target size, drives
the greeter, session and launcher, and screendumps PPM frames into
<out>/raw. Also writes <out>/meta.json with the frame index of each phase.
"""

import argparse
import json
import os
import shutil
import socket
import subprocess
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
QMP_PATH = '/tmp/dominux-qmp.sock'
CONSOLE = '/tmp/dominux-console.log'
QEMU_LOG = '/tmp/dominux-qemu.log'


class Qmp:
    def __init__(self, path, timeout=30):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(timeout)
        self.sock.connect(path)
        self.stream = self.sock.makefile('rwb')
        self.read()
        self.command('qmp_capabilities')

    def read(self):
        while True:
            line = self.stream.readline()
            if not line:
                raise RuntimeError('qmp: connection closed')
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
            raise RuntimeError('qmp: %s failed: %s' % (name, reply['error']))
        return reply.get('return')

    def screendump(self, path):
        self.command('screendump', {'filename': path})

    def key(self, qcode):
        events = [
            {'type': 'key', 'data': {'down': True, 'key': {'type': 'qcode', 'data': qcode}}},
            {'type': 'key', 'data': {'down': False, 'key': {'type': 'qcode', 'data': qcode}}},
        ]
        self.command('input-send-event', {'events': events})

    def chord(self, *keys):
        events = [{'type': 'key', 'data': {'down': True, 'key': {'type': 'qcode', 'data': key}}}
                  for key in keys]
        events += [{'type': 'key', 'data': {'down': False, 'key': {'type': 'qcode', 'data': key}}}
                   for key in reversed(keys)]
        self.command('input-send-event', {'events': events})


class Console:
    def __init__(self, path):
        self.path = path

    def text(self):
        try:
            with open(self.path, 'rb') as handle:
                return handle.read().decode('utf-8', 'replace')
        except OSError:
            return ''

    def wait(self, marker, timeout, abort_on_fail=True):
        pattern = 'DOMINUX_MARKER: ' + marker
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            content = self.text()
            if pattern in content:
                return True
            if abort_on_fail and 'DOMINUX_MARKER: FAIL' in content:
                raise RuntimeError('guest reported FAIL while waiting for %s' % marker)
            time.sleep(0.02)
        return False


class Capture:
    def __init__(self, qmp, directory, fps):
        self.qmp = qmp
        self.directory = directory
        self.fps = fps
        self.index = 0
        self.segments = []
        self.durations = []

    def _one(self):
        self.index += 1
        path = os.path.join(self.directory, 'frame-%05d.ppm' % self.index)
        self.qmp.screendump(path)
        return self.index

    def record(self, seconds, actions=None):
        """Capture frames for `seconds`; run (offset_seconds, callable) actions."""
        actions = list(actions or [])
        actions.sort(key=lambda item: item[0])
        start = time.monotonic()
        end = start + seconds
        interval = 1.0 / self.fps
        next_at = start
        done = 0
        frames = 0
        while True:
            now = time.monotonic()
            while done < len(actions) and actions[done][0] <= now - start:
                actions[done][1]()
                done += 1
            if now >= end:
                break
            if now >= next_at:
                self._one()
                frames += 1
                next_at += interval
                if next_at < now:
                    next_at = now + interval
            wait = min(end, next_at) - time.monotonic()
            while done < len(actions) and actions[done][0] <= time.monotonic() - start:
                actions[done][1]()
                done += 1
            if wait > 0:
                time.sleep(min(wait, 0.02))
        self.durations.append((seconds, frames))
        return frames


def qemu_command(args):
    command = ['qemu-system-x86_64']
    if os.path.exists('/dev/kvm'):
        command.append('-enable-kvm')
    command += ['-m', str(args.memory), '-smp', str(args.cpus)]
    command += ['-kernel', os.path.join(ROOT, 'kernel/out/bzImage')]
    command += ['-initrd', os.path.join(ROOT, 'dist/initramfs-session.cpio.gz')]
    command += ['-append', 'console=ttyS0 loglevel=7 video=Virtual-1:%dx%d@60' % (args.width, args.height)]
    command += ['-device', 'virtio-gpu-pci',
                '-global', 'virtio-gpu-pci.xres=%d' % args.width,
                '-global', 'virtio-gpu-pci.yres=%d' % args.height]
    command += ['-device', 'virtio-gpu-gl-pci,venus=on,blob=on,hostmem=256M',
                '-global', 'virtio-gpu-gl-pci.xres=%d' % args.width,
                '-global', 'virtio-gpu-gl-pci.yres=%d' % args.height]
    command += ['-vga', 'none']
    command += ['-device', 'qemu-xhci', '-device', 'usb-kbd', '-device', 'usb-tablet']
    command += ['-drive', 'file=%s,format=raw,if=virtio' % os.path.join(ROOT, 'dist/dominux.img')]
    command += ['-display', 'egl-headless,rendernode=/dev/dri/renderD128']
    command += ['-qmp', 'unix:%s,server,nowait' % QMP_PATH]
    command += ['-serial', 'file:%s' % CONSOLE]
    command += ['-no-reboot']
    return command


def wait_qmp(timeout=30):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if os.path.exists(QMP_PATH):
            try:
                return Qmp(QMP_PATH)
            except OSError:
                pass
        time.sleep(0.1)
    raise RuntimeError('QMP socket %s did not appear' % QMP_PATH)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--fps', type=int, default=12)
    parser.add_argument('--out', default=os.path.join(ROOT, 'build/demo-frames'))
    parser.add_argument('--width', type=int, default=800)
    parser.add_argument('--height', type=int, default=600)
    parser.add_argument('--cpus', type=int, default=8)
    parser.add_argument('--memory', type=int, default=8192)
    parser.add_argument('--keep', action='store_true')
    args = parser.parse_args()

    raw = os.path.join(args.out, 'raw')
    if os.path.isdir(raw):
        shutil.rmtree(raw)
    os.makedirs(raw)
    subprocess.run(['pkill', '-f', 'qemu-system-x86_64'], check=False)
    time.sleep(1)
    for path in (CONSOLE, QMP_PATH, QEMU_LOG):
        if os.path.exists(path):
            os.remove(path)

    with open(QEMU_LOG, 'wb') as log:
        proc = subprocess.Popen(qemu_command(args), stdout=log, stderr=subprocess.STDOUT)
    qmp = wait_qmp()
    console = Console(CONSOLE)
    cap = Capture(qmp, raw, args.fps)
    meta = {'fps': args.fps, 'width': args.width, 'height': args.height,
            'cpus': args.cpus, 'memory': args.memory, 'phases': []}
    timeline = time.monotonic()

    def phase(name, start_index):
        meta['phases'].append({'name': name, 'start_frame': start_index + 1,
                               'end_frame': cap.index, 't': round(time.monotonic() - timeline, 2)})
        print('phase %-14s frames %d..%d (t=%.1fs)' % (name, start_index + 1, cap.index,
                                                        time.monotonic() - timeline), flush=True)

    if not console.wait('SPLASH_READY', 45):
        raise RuntimeError('SPLASH_READY never appeared')
    print('SPLASH_READY at %.1fs' % (time.monotonic() - timeline), flush=True)
    mark = None
    start_index = cap.index
    while True:
        cap.record(1.0 / args.fps)
        if mark is None and 'DOMINUX_MARKER: GREETER_FIRST_FRAME' in console.text():
            mark = time.monotonic()
            print('GREETER_FIRST_FRAME at %.1fs' % (mark - timeline), flush=True)
        if mark is not None and time.monotonic() - mark >= 1.5:
            break
        if time.monotonic() - timeline > 20:
            break
    phase('splash-greeter', start_index)

    start_index = cap.index
    actions = [(0.15, lambda: qmp.key('right')),
               (1.05, lambda: qmp.key('left'))]
    cap.record(2.0, actions)
    phase('session-chooser', start_index)

    start_index = cap.index
    actions = []
    for i, character in enumerate('dominux'):
        actions.append((0.12 + i * 0.13, (lambda c=character: qmp.key(c))))
    actions.append((0.12 + 7 * 0.13 + 0.45, lambda: qmp.key('ret')))
    cap.record(2.3, actions)
    phase('password-login', start_index)

    if not console.wait('SESSION_STARTED', 20):
        raise RuntimeError('SESSION_STARTED never appeared')
    print('SESSION_STARTED at %.1fs' % (time.monotonic() - timeline), flush=True)
    if not console.wait('SESSION_READY', 120):
        raise RuntimeError('SESSION_READY never appeared')
    print('SESSION_READY at %.1fs' % (time.monotonic() - timeline), flush=True)

    start_index = cap.index
    cap.record(7.0)
    phase('desktop', start_index)

    start_index = cap.index
    actions = [(0.25, lambda: qmp.chord('meta_l', 'd'))]
    for i, character in enumerate('xterm'):
        actions.append((1.6 + i * 0.12, (lambda c=character: qmp.key(c))))
    actions.append((2.9, lambda: qmp.key('ret')))
    cap.record(6.0, actions)
    phase('terminal-launch', start_index)

    start_index = cap.index
    actions = []
    for i, character in enumerate('neofetch'):
        actions.append((0.15 + i * 0.10, (lambda c=character: qmp.key(c))))
    actions.append((0.15 + 8 * 0.10 + 0.35, lambda: qmp.key('ret')))
    cap.record(5.2, actions)
    phase('neofetch', start_index)

    meta['frames'] = cap.index
    meta['capture_seconds'] = [(round(seconds, 2), frames) for seconds, frames in cap.durations]
    with open(os.path.join(args.out, 'meta.json'), 'w', encoding='utf-8') as handle:
        json.dump(meta, handle, indent=2)
    print('captured %d frames: %s' % (cap.index, meta['capture_seconds']), flush=True)

    try:
        qmp.command('quit')
    except Exception:
        pass
    if not args.keep:
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.terminate()
    print('done', flush=True)


if __name__ == '__main__':
    main()

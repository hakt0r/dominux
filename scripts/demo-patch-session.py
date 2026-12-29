#!/usr/bin/env python3
"""Patch the staged session script for a clean desktop recording.

usage: demo-patch-session.py SRC DST

Removes the --apps xterm test payload, drops the terminal-window wait/float
block, sets the hostname to dominux, starts the gentle per-core load, and
marks SESSION_READY as soon as the bar window is up, keeping the session
process alive without failing on a missing test terminal or bar log line.
"""

import sys


def replace_once(text, old, new, label):
    if old not in text:
        raise SystemExit('demo-patch-session: %s not found' % label)
    return text.replace(old, new, 1)


def main(argv):
    if len(argv) != 3:
        raise SystemExit(__doc__)
    src, dst = argv[1], argv[2]
    text = open(src, 'r', encoding='utf-8').read()

    apps_arg = (
        "        --apps \"xterm -fa 'DejaVu Sans Mono' -fs 12 -T 'dominux terminal' "
        "-bg '#101010' -fg '#d0d0d0' -e /usr/local/bin/dominux-sessioncheck-terminal\" \\\n"
    )
    text = replace_once(text, apps_arg, '', '--apps block')

    text = replace_once(
        text,
        ': >"$SESSION_LOG"\ncd /',
        ': >"$SESSION_LOG"\nprintf \'dominux\\n\' > /proc/sys/kernel/hostname 2>/dev/null || true\ncd /',
        'session log anchor',
    )

    text = replace_once(
        text,
        "bar_line=$(grep -m1 'dominux bar: .* top ' \"$LOG\" 2>/dev/null | tail -n1)",
        "bar_line=$(grep -m1 'dominux bar: .* top ' \"$LOG\" \"$SESSION_LOG\" 2>/dev/null | tail -n1)",
        'bar top log',
    )
    text = replace_once(
        text,
        "bar_line=$(grep -m1 'dominux bar: .* bottom ' \"$LOG\" 2>/dev/null | tail -n1)",
        "bar_line=$(grep -m1 'dominux bar: .* bottom ' \"$LOG\" \"$SESSION_LOG\" 2>/dev/null | tail -n1)",
        'bar bottom log',
    )
    backend_block = (
        "case $bar_line in\n"
        "    *' wgpu top '*|*' wgpu bottom '*) mark \"BAR_BACKEND wgpu\" ;;\n"
        "    *) mark \"FAIL the bar did not report the wgpu backend\" ;;\n"
        "esac\n"
    )
    text = replace_once(
        text,
        backend_block,
        "case $bar_line in\n    *' wgpu '*) mark \"BAR_BACKEND wgpu\" ;;\nesac\n",
        'backend check',
    )

    start_marker = "wait_window 'dominux terminal' 180 50"
    end_marker = "wait \"$SESSION_PID\""
    start = text.find(start_marker)
    if start < 0:
        raise SystemExit('demo-patch-session: terminal wait block not found')
    end = text.find(end_marker, start)
    if end < 0:
        raise SystemExit('demo-patch-session: session wait tail not found')
    tail = (
        'if [ -x /usr/lib/dominux/demo-cpu-load ]; then\n'
        '    /usr/bin/python3 /usr/lib/dominux/demo-cpu-load >/dev/null 2>&1 &\n'
        'fi\n'
        'mark "SESSION_READY"\n'
        'wait "$SESSION_PID"\n'
        'mark "SESSION_EXITED $?"\n'
        'sleep 3600\n'
    )
    text = text[:start] + tail

    with open(dst, 'w', encoding='utf-8') as handle:
        handle.write(text)
    print('demo-patch-session: patched %s -> %s' % (src, dst))


if __name__ == '__main__':
    main(sys.argv)

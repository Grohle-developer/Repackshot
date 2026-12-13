#!/usr/bin/env python3
# SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
# Watch a file: sends a .glb to a Repackshot running on this computer every time it changes on disk.
# For any modelling program that can export glTF on save, with or without an add-on of its own:
#
#   python watch.py path/to/Housing.glb --program freecad --object Housing
#
# It needs only Python 3.8 and the standard library, shares link_core.py with the Blender add-on, and
# talks only to 127.0.0.1. Stop it with Ctrl+C. The wire is documented in docs/LINKS.md.

import argparse
import os
import sys
import time

try:
    from . import link_core
except ImportError:  # run as a script
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import link_core


def signature(path):
    """What says that a file changed: its size and modification time, or None while it is not there."""
    try:
        st = os.stat(path)
    except OSError:
        return None
    return (st.st_size, st.st_mtime_ns)


def watch(path, program, obj="", data_dir="", interval=1.0, send_first=False, sleep=time.sleep, post=None, say=print, cycles=None):
    """Polls `path`; each time it changes and then stays the same for one more poll (the exporter finished
    writing), reads the pairing file afresh and posts the file. Errors are said, not raised: the program
    keeps watching. `cycles` bounds the loop (tests); None runs until interrupted."""
    post = post or link_core.post
    name = os.path.basename(path)
    sent = None if send_first else signature(path)
    pending = None
    n = 0
    while cycles is None or n < cycles:
        n += 1
        now = signature(path)
        if now is not None and now != sent:
            if now == pending:
                try:
                    with open(path, "rb") as f:
                        body = f.read()
                    answer = post(link_core.read_pairing(data_dir), body, name, obj or os.path.splitext(name)[0], program)
                    say("Sent %s (%d bytes)" % (answer.get("name", name), len(body)))
                except (link_core.LinkError, OSError) as e:
                    say("Not sent: %s" % e)
                sent = now
                pending = None
            else:
                pending = now
        sleep(interval)


def main(argv=None):
    ap = argparse.ArgumentParser(description="Send a .glb to Repackshot whenever it changes on disk.")
    ap.add_argument("file", help="the .glb the modelling program exports")
    ap.add_argument("--program", default="watch", help="the program's name, to tell links apart (default: watch)")
    ap.add_argument("--object", default="", help="the object or collection name (default: the file name without extension)")
    ap.add_argument("--data-dir", default="", help="Repackshot's data folder, for a portable copy")
    ap.add_argument("--interval", type=float, default=1.0, help="seconds between looks at the file")
    ap.add_argument("--send-now", action="store_true", help="send the file as it is now, then watch")
    args = ap.parse_args(argv)
    if not args.file.lower().endswith((".glb", ".gltf")):
        ap.error("the file must be a .glb (or a self-contained .gltf)")
    print("Watching %s; Ctrl+C stops." % args.file)
    try:
        watch(args.file, link_core.clean_program(args.program), args.object, args.data_dir, max(0.2, args.interval), args.send_now)
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())

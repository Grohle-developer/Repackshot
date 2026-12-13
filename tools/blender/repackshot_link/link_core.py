# SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
# Repackshot Link for Blender: the part that does not need Blender.
#
# It finds the pairing file the Repackshot launcher writes in its data folder, reads the port and the
# link token from it, and posts a model to `POST /api/link/model` on 127.0.0.1. Only the Python
# standard library is used, and nothing is ever sent anywhere but to 127.0.0.1.
#
# The wire is documented in docs/LINKS.md of the Repackshot repository.

import json
import os
import urllib.error
import urllib.parse
import urllib.request

PROGRAM = "blender"
TOKEN_HEADER = "X-Repackshot-Link-Token"
MAX_MODEL = 256 * 1024 * 1024
TOKEN_LENGTH = 32


class LinkError(Exception):
    """Something the person can act on: the message says what."""


class Pairing:
    """The port and the add-on's token of a running launcher."""

    def __init__(self, port, token):
        self.port = port
        self.token = token

    def __repr__(self):  # the token is never shown
        return "Pairing(port=%d)" % self.port

    @property
    def base(self):
        return "http://127.0.0.1:%d" % self.port


def default_data_dir(environ=None, windows=None):
    """Where the launcher keeps its data folder when it is not portable.

    Windows: %LOCALAPPDATA%\\Repackshot. Elsewhere: $XDG_DATA_HOME/repackshot, else
    ~/.local/share/repackshot. A portable launcher keeps it next to the program: set the data
    folder in the add-on's preferences then.
    """
    env = os.environ if environ is None else environ
    if windows is None:
        windows = os.name == "nt"
    if windows:
        base = env.get("LOCALAPPDATA") or os.path.join(env.get("USERPROFILE", ""), "AppData", "Local")
        return os.path.join(base, "Repackshot")
    base = env.get("XDG_DATA_HOME") or os.path.join(env.get("HOME", os.path.expanduser("~")), ".local", "share")
    return os.path.join(base, "repackshot")


def pairing_path(data_dir=""):
    """The pairing file inside `data_dir` (the default data folder when it is empty)."""
    return os.path.join(data_dir or default_data_dir(), "link", "pairing.json")


def parse_pairing(text):
    """The pairing in the text of `pairing.json`; LinkError when it is not one."""
    try:
        data = json.loads(text)
    except ValueError:
        raise LinkError("The pairing file is damaged. Restart Repackshot or press Pair again in its Live link section.")
    if not isinstance(data, dict) or data.get("app") != "repackshot":
        raise LinkError("That is not Repackshot's pairing file.")
    port = data.get("port")
    token = data.get("token")
    if not isinstance(port, int) or isinstance(port, bool) or not 0 < port < 65536:
        raise LinkError("The pairing file has no valid port.")
    if not isinstance(token, str) or len(token) != TOKEN_LENGTH or any(c not in "0123456789abcdef" for c in token):
        raise LinkError("The pairing file has no valid key.")
    return Pairing(port, token)


def read_pairing(data_dir=""):
    """Reads the pairing file of a launcher that is running."""
    path = pairing_path(data_dir)
    try:
        with open(path, "r", encoding="utf-8") as f:
            return parse_pairing(f.read())
    except FileNotFoundError:
        raise LinkError("Repackshot is not running (no pairing file at %s). Start it, or set its data folder in the add-on preferences." % path)
    except OSError as e:
        raise LinkError("Cannot read the pairing file %s: %s" % (path, e))


def clean_name(name):
    """A file name the launcher takes: the last path segment, with a .glb extension."""
    base = os.path.basename(name.replace("\\", "/")) or "model"
    if not base.lower().endswith((".glb", ".gltf")):
        base += ".glb"
    return base


def clean_program(name):
    """A program name the launcher takes: lower case letters, digits, space, dot, dash, underscore."""
    kept = "".join(c for c in name.lower() if c.isalnum() or c in " ._-").strip()[:40]
    return kept or "other"


def build_request(pairing, body, name, obj="", program=PROGRAM):
    """What to send: the URL, the headers and the body of `POST /api/link/model`.

    `body` is the bytes of a .glb file. No Origin, Referer or cookie is ever added.
    """
    if not body:
        raise LinkError("The export is empty.")
    if len(body) > MAX_MODEL:
        raise LinkError("The model is larger than 256 MiB: Repackshot would refuse it.")
    query = urllib.parse.urlencode({"name": clean_name(name), "program": program, "object": obj}, quote_via=urllib.parse.quote)
    url = "%s/api/link/model?%s" % (pairing.base, query)
    headers = {
        TOKEN_HEADER: pairing.token,
        "Content-Type": "application/octet-stream",
        "Content-Length": str(len(body)),
    }
    return url, headers, body


# No proxy, whatever the environment says: this talks to the same computer.
_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def _explain(e):
    if isinstance(e, urllib.error.HTTPError):
        try:
            detail = json.loads(e.read().decode("utf-8", "replace")).get("message", "")
        except Exception:
            detail = ""
        e.close()
        if e.code == 401:
            return "Repackshot did not accept the key. Press Pair in the add-on (Repackshot may have restarted or paired again)."
        if e.code == 403 and "off" in detail:
            return "The link is switched off in Repackshot (Live link section of the inspector)."
        if e.code == 413:
            return "Repackshot refused the model: it is too large."
        return "Repackshot answered %d: %s" % (e.code, detail or e.reason)
    return "Cannot reach Repackshot: %s" % getattr(e, "reason", e)


def post(pairing, body, name, obj="", program=PROGRAM, timeout=120, opener=None):
    """Posts a model; returns the launcher's answer ({"seq", "name", "bytes"})."""
    url, headers, data = build_request(pairing, body, name, obj, program)
    request = urllib.request.Request(url, data=data, headers=headers, method="POST")
    try:
        with (opener or _OPENER).open(request, timeout=timeout) as r:
            return json.loads(r.read().decode("utf-8"))
    except (urllib.error.URLError, OSError) as e:
        raise LinkError(_explain(e))


def ping(pairing, timeout=5, opener=None):
    """Asks the launcher whether this key is accepted; returns its answer."""
    request = urllib.request.Request(pairing.base + "/api/link/ping", headers={TOKEN_HEADER: pairing.token}, method="GET")
    try:
        with (opener or _OPENER).open(request, timeout=timeout) as r:
            return json.loads(r.read().decode("utf-8"))
    except (urllib.error.URLError, OSError) as e:
        raise LinkError(_explain(e))

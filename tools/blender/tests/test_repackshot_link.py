# SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
# Tests of the Blender add-on that run without Blender: the request it builds, the pairing file it
# reads, and (with `bpy` replaced by a stand-in) its registration and the save handler.
#
#   python -m unittest discover -s tools/blender/tests -v
#
# Python 3.8 or newer; only the standard library.

import importlib.util
import json
import os
import sys
import tempfile
import threading
import types
import unittest
import urllib.parse
from http.server import BaseHTTPRequestHandler, HTTPServer

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
ADDON = os.path.join(HERE, "..", "repackshot_link")
sys.path.insert(0, os.path.join(HERE, ".."))

# link_core needs no Blender: it is loaded by itself, without the package's __init__ (which imports bpy).
_spec = importlib.util.spec_from_file_location("link_core_alone", os.path.join(ADDON, "link_core.py"))
link_core = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(link_core)

TOKEN = "00112233445566778899aabbccddeeff"
GLB = b"glTF" + (2).to_bytes(4, "little") + (20).to_bytes(4, "little") + b"\x07" * 8


def pairing_text(port=4321, token=TOKEN, app="repackshot"):
    return json.dumps({"app": app, "link": 1, "port": port, "token": token, "pid": 7})


class PairingFile(unittest.TestCase):
    def test_a_good_file_is_read(self):
        p = link_core.parse_pairing(pairing_text())
        self.assertEqual((p.port, p.token), (4321, TOKEN))
        self.assertEqual(p.base, "http://127.0.0.1:4321")
        self.assertNotIn(TOKEN, repr(p))

    def test_bad_files_are_refused_with_a_sentence(self):
        for text in [
            "not json",
            "[]",
            pairing_text(app="other"),
            pairing_text(port=0),
            pairing_text(port=70000),
            pairing_text(port="4321"),
            pairing_text(token="short"),
            pairing_text(token="G" * 32),
            pairing_text(token=TOKEN.upper()),
        ]:
            with self.assertRaises(link_core.LinkError, msg=text):
                link_core.parse_pairing(text)

    def test_the_default_folder_per_system(self):
        win = {"LOCALAPPDATA": "C:\\Users\\a\\AppData\\Local"}
        self.assertEqual(link_core.default_data_dir(win, True), os.path.join(win["LOCALAPPDATA"], "Repackshot"))
        self.assertEqual(link_core.default_data_dir({"USERPROFILE": "C:\\Users\\a"}, True), os.path.join("C:\\Users\\a", "AppData", "Local", "Repackshot"))
        self.assertEqual(link_core.default_data_dir({"XDG_DATA_HOME": "/x"}, False), os.path.join("/x", "repackshot"))
        self.assertEqual(link_core.default_data_dir({"HOME": "/home/a"}, False), os.path.join("/home/a", ".local", "share", "repackshot"))

    def test_reading_from_a_data_folder(self):
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaises(link_core.LinkError) as missing:
                link_core.read_pairing(d)
            self.assertIn("not running", str(missing.exception))
            os.makedirs(os.path.join(d, "link"))
            with open(os.path.join(d, "link", "pairing.json"), "w", encoding="utf-8") as f:
                f.write(pairing_text(5555))
            self.assertEqual(link_core.read_pairing(d).port, 5555)
            self.assertEqual(link_core.pairing_path(d), os.path.join(d, "link", "pairing.json"))


class RequestBuilding(unittest.TestCase):
    def setUp(self):
        self.pairing = link_core.Pairing(4321, TOKEN)

    def test_the_request_has_the_token_the_name_and_no_browser_headers(self):
        url, headers, body = link_core.build_request(self.pairing, GLB, "C:\\tmp\\Housing", "Case & lid")
        parts = urllib.parse.urlsplit(url)
        self.assertEqual((parts.scheme, parts.netloc, parts.path), ("http", "127.0.0.1:4321", "/api/link/model"))
        q = urllib.parse.parse_qs(parts.query)
        self.assertEqual(q, {"name": ["Housing.glb"], "program": ["blender"], "object": ["Case & lid"]})
        self.assertEqual(headers[link_core.TOKEN_HEADER], TOKEN)
        self.assertEqual(headers["Content-Length"], str(len(GLB)))
        for forbidden in ("Origin", "Referer", "Cookie"):
            self.assertNotIn(forbidden, headers)
        self.assertEqual(body, GLB)

    def test_names(self):
        self.assertEqual(link_core.clean_name("a/b/Case.GLB"), "Case.GLB")
        self.assertEqual(link_core.clean_name("Case"), "Case.glb")
        self.assertEqual(link_core.clean_name(""), "model.glb")

    def test_an_empty_or_huge_export_is_not_sent(self):
        with self.assertRaises(link_core.LinkError):
            link_core.build_request(self.pairing, b"", "a.glb")
        with self.assertRaises(link_core.LinkError):
            link_core.build_request(self.pairing, b"x" * (link_core.MAX_MODEL + 1), "a.glb")


class Recorder(BaseHTTPRequestHandler):
    seen = []
    status = 202

    def log_message(self, *args):
        pass

    def _answer(self, status, payload):
        data = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        Recorder.seen.append((self.path, dict(self.headers), body))
        if Recorder.status == 202:
            self._answer(202, {"seq": 1, "name": "Housing.glb", "bytes": len(body)})
        else:
            self._answer(Recorder.status, {"error": "x", "message": "the link is switched off"})

    def do_GET(self):
        Recorder.seen.append((self.path, dict(self.headers), b""))
        self._answer(200, {"app": "repackshot", "link": 1})


class OverTheWire(unittest.TestCase):
    def setUp(self):
        Recorder.seen = []
        Recorder.status = 202
        self.server = HTTPServer(("127.0.0.1", 0), Recorder)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.pairing = link_core.Pairing(self.server.server_address[1], TOKEN)

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()

    def test_post_and_ping_reach_the_launcher_with_the_token(self):
        answer = link_core.post(self.pairing, GLB, "Housing.glb", "Case")
        self.assertEqual(answer["bytes"], len(GLB))
        path, headers, body = Recorder.seen[-1]
        self.assertTrue(path.startswith("/api/link/model?name=Housing.glb&program=blender&object=Case"))
        self.assertEqual(headers[link_core.TOKEN_HEADER], TOKEN)
        self.assertEqual(body, GLB)
        self.assertNotIn("Origin", headers)
        self.assertEqual(link_core.ping(self.pairing)["app"], "repackshot")
        self.assertEqual(Recorder.seen[-1][0], "/api/link/ping")

    def test_a_refusal_is_explained(self):
        Recorder.status = 403
        with self.assertRaises(link_core.LinkError) as e:
            link_core.post(self.pairing, GLB, "a.glb")
        self.assertIn("switched off", str(e.exception))

    def test_nothing_listening_is_explained(self):
        dead = link_core.Pairing(1, TOKEN)
        with self.assertRaises(link_core.LinkError) as e:
            link_core.ping(dead, timeout=2)
        self.assertIn("Cannot reach Repackshot", str(e.exception))


class WatchAFile(unittest.TestCase):
    def setUp(self):
        spec = importlib.util.spec_from_file_location("watch_alone", os.path.join(ADDON, "watch.py"))
        self.watch = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.watch)
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        os.makedirs(os.path.join(self.dir.name, "link"))
        with open(os.path.join(self.dir.name, "link", "pairing.json"), "w", encoding="utf-8") as f:
            f.write(pairing_text(4444))
        self.path = os.path.join(self.dir.name, "Housing.glb")
        self.sent = []
        self.said = []

    def post(self, pairing, body, name, obj, program):
        self.sent.append((pairing.port, body, name, obj, program))
        return {"name": name}

    def run_watch(self, edits, **kw):
        """Runs one poll per entry of `edits`: a function that changes the file before that poll."""
        polls = iter(edits)

        def sleep(_):
            next(polls, lambda: None)()

        self.watch.watch(self.path, "freecad", data_dir=self.dir.name, sleep=sleep, post=self.post, say=self.said.append, cycles=len(edits) + 1, **kw)

    def write(self, data, bump=0):
        def f():
            with open(self.path, "wb") as h:
                h.write(data)
            st = os.stat(self.path)
            os.utime(self.path, ns=(st.st_atime_ns, st.st_mtime_ns + bump))

        return f

    def test_a_change_is_sent_once_it_has_settled(self):
        self.write(GLB)()
        # Untouched at first; a change; the same file again (still being written, settled next poll); then quiet.
        self.run_watch([lambda: None, self.write(GLB + b"1", 1000), lambda: None, lambda: None, lambda: None])
        self.assertEqual(len(self.sent), 1)
        port, body, name, obj, program = self.sent[0]
        self.assertEqual((port, body, name, obj, program), (4444, GLB + b"1", "Housing.glb", "Housing", "freecad"))
        self.assertIn("Sent Housing.glb", self.said[0])

    def test_a_file_still_changing_is_not_sent_yet(self):
        self.write(GLB)()
        self.run_watch([self.write(GLB + b"1", 1000), self.write(GLB + b"22", 2000), self.write(GLB + b"333", 3000)])
        self.assertEqual(self.sent, [])

    def test_send_first_sends_the_file_as_it_is(self):
        self.write(GLB)()
        self.run_watch([lambda: None, lambda: None], send_first=True)
        self.assertEqual(len(self.sent), 1)

    def test_no_launcher_is_said_and_watching_goes_on(self):
        self.write(GLB)()
        os.remove(os.path.join(self.dir.name, "link", "pairing.json"))
        self.run_watch([self.write(GLB + b"1", 1000), lambda: None, lambda: None])
        self.assertEqual(self.sent, [])
        self.assertTrue(any("not running" in m for m in self.said), self.said)

    def test_program_names(self):
        self.assertEqual(link_core.clean_program("FreeCAD 1.0"), "freecad 1.0")
        self.assertEqual(link_core.clean_program("<>"), "other")


# --- The Blender side, with `bpy` replaced -----------------------------------------------------------------------


def fake_bpy():
    bpy = types.ModuleType("bpy")
    app = types.ModuleType("bpy.app")
    handlers = types.ModuleType("bpy.app.handlers")
    handlers.persistent = lambda f: f
    handlers.save_post = []
    app.handlers = handlers
    props = types.ModuleType("bpy.props")
    for name in ("BoolProperty", "PointerProperty", "StringProperty"):
        setattr(props, name, lambda **kw: ("prop", kw))
    tps = types.ModuleType("bpy.types")
    for name in ("AddonPreferences", "Operator", "Panel", "Collection", "Scene"):
        setattr(tps, name, type(name, (), {}))
    utils = types.ModuleType("bpy.utils")
    utils.registered = []
    utils.register_class = utils.registered.append
    utils.unregister_class = utils.registered.remove
    bpy.app, bpy.props, bpy.types, bpy.utils = app, props, tps, utils
    bpy.ops = types.SimpleNamespace()
    return {"bpy": bpy, "bpy.app": app, "bpy.app.handlers": handlers, "bpy.props": props, "bpy.types": tps, "bpy.utils": utils}


class InsideBlender(unittest.TestCase):
    def setUp(self):
        self.saved = {k: sys.modules.get(k) for k in list(fake_bpy()) + ["repackshot_link"]}
        sys.modules.pop("repackshot_link", None)
        sys.modules.update(fake_bpy())
        import repackshot_link

        self.addon = repackshot_link

    def tearDown(self):
        for k, v in self.saved.items():
            if v is None:
                sys.modules.pop(k, None)
            else:
                sys.modules[k] = v

    def test_it_registers_and_unregisters_cleanly(self):
        a = self.addon
        a.register()
        import bpy

        self.assertEqual(len(bpy.utils.registered), 4)
        self.assertIn(a._on_save, bpy.app.handlers.save_post)
        self.assertTrue(hasattr(bpy.types.Scene, "repackshot_link_collection"))
        a.unregister()
        self.assertEqual(bpy.utils.registered, [])
        self.assertNotIn(a._on_save, bpy.app.handlers.save_post)
        self.assertFalse(hasattr(bpy.types.Scene, "repackshot_link_on_save"))

    def test_the_save_handler_sends_only_when_asked_and_never_raises(self):
        a = self.addon
        import bpy

        sent = []
        a.send_collection = lambda context, collection: sent.append(collection)
        scene = types.SimpleNamespace(repackshot_link_on_save=False, repackshot_link_collection="Case")
        bpy.context = types.SimpleNamespace(scene=scene)
        a._on_save(None)
        self.assertEqual(sent, [])
        scene.repackshot_link_on_save = True
        a._on_save(None)
        self.assertEqual(sent, ["Case"])
        scene.repackshot_link_collection = None
        a._on_save(None)
        self.assertEqual(sent, ["Case"])
        scene.repackshot_link_collection = "Case"

        def boom(context, collection):
            raise RuntimeError("no Repackshot")

        a.send_collection = boom
        a._on_save(None)  # printed, not raised

    def test_a_collection_without_visible_objects_says_so(self):
        a = self.addon
        view_layer = types.SimpleNamespace()
        collection = types.SimpleNamespace(name="Empty", all_objects=[types.SimpleNamespace(visible_get=lambda view_layer=None: False)])
        with self.assertRaises(a.link_core.LinkError):
            a.export_collection_glb(types.SimpleNamespace(view_layer=view_layer), collection, "x.glb")


if __name__ == "__main__":
    unittest.main()

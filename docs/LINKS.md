# Live links: sending a model to Repackshot from another program

A modelling program on the same computer can send its model to the open Repackshot project. Repackshot
replaces the model that is linked to it with the new one, through the matching of *File ▸ Replace model…*
(ROADMAP Y2): the parts that are still there keep their materials, labels, variants and moves, in one undo
step. Nothing leaves the computer: the file goes from the program to the desktop launcher's local port, and
from there to its own window.

This is the desktop application's: the browser version and the Android app have no launcher to talk to.

## For people

1. Install the add-on. The desktop packages carry it as `addons/blender/repackshot_link.zip` next to the
   program (the portable's folder, or the folder the installer chose). In Blender 4.x:
   *Edit ▸ Preferences ▸ Add-ons ▸ Install from Disk…* (in 4.2 and later, the arrow in the top right of the
   Add-ons page), choose the zip and tick *Repackshot Link*.
2. Start Repackshot. In Blender, *Properties ▸ Scene ▸ Repackshot Link*: choose the **collection** to send and
   press **Pair**. (With a portable Repackshot, set *Repackshot data folder* in the add-on's preferences to its
   `data` folder.)
3. Press **Send to Repackshot**, or tick **Send on save**.
4. The first time, Repackshot's inspector (nothing selected) shows *Live link* with the model that arrived and a
   button *Replace <model> and link* for each model of the project. From then on the model remembers the link
   (the program and the collection's name; it is saved with the project) and every model that arrives replaces it
   on its own (*Auto-update*). Switch *Auto-update* off and it waits for *Update now*.
5. The Y2 sheet opens only when the matcher is unsure (a match to confirm, or parts lost while others appeared).
   *Preferences ▸ Import defaults ▸ Linked models: open the replace sheet* can ask for it every time.

*Live link ▸ Accept models from other programs* switches the whole thing off (the launcher then refuses
every model). *Pair again* makes a new key: add-ons paired before stop working until they read the new one
(they read it by themselves on their next call).

## The security design

The launcher listens on `127.0.0.1` only, and any web page the person opens could try to reach it. The link
adds one more way in, so it is built to be harder to misuse than the rest:

- **A second key, only for this.** The launcher makes a random 128-bit *link token* at each start, separate from the
  page's token. It opens only `GET /api/link/ping` and `POST /api/link/model`. The page's token opens neither of
  those, and the link token opens nothing else (no render, no file, no setting).
- **Shared through a file, not a number to type.** The launcher writes `<data>/link/pairing.json`
  (`%LOCALAPPDATA%\Repackshot\link\pairing.json`, `~/.local/share/repackshot/link/pairing.json`, or `data/link/`
  next to a portable program) with the port and the token. On Unix it is created with mode `0600`; on Windows it
  is in the person's own profile. Whoever can read the person's data folder is the person; a web page, another
  user's process and the network cannot. The file is removed when the launcher closes, and rewritten with a new
  token by *Pair again*. It is not a pairing code on screen because there is nothing to type or to shoulder-surf:
  the person's own account is the proof.
- **No browser.** The add-on routes refuse any request that carries an `Origin`, `Referer` or `Sec-Fetch-*`
  header (403): every browser sends them and no script does. No CORS header is ever granted. A foreign `Host`
  (DNS rebinding) is refused with 421 before anything else, as on every route.
- **Bounded.** 256 MiB at most (413 before any byte is read), a `Content-Length` is required, the bytes must be a
  valid glTF binary (`glTF`, version 2, the length it says), the name is cut to its last path segment, and the
  program and object names are cleaned. The file is written to the data folder and nowhere else, and at most eight
  waiting models are kept.
- **Off switch.** *Accept models from other programs* is a marker file in the data folder: it outlives a restart.

## The wire, for any program

Everything is HTTP/1.1 to `127.0.0.1:<port>`. Read `pairing.json`:

```json
{ "app": "repackshot", "link": 1, "port": 51234, "token": "0123456789abcdef0123456789abcdef", "pid": 4242 }
```

Send the token in `X-Repackshot-Link-Token`. Do not send `Origin`, `Referer` or `Sec-Fetch-*` (an HTTP library
that is not a browser does not). Do not use a proxy for `127.0.0.1`.

| Call | What |
| --- | --- |
| `GET /api/link/ping` | `200 {"app":"repackshot","link":1,"version":"…"}` when the key is accepted; `401` wrong key; `403 link-off` when the person switched the link off. |
| `POST /api/link/model?name=<file>.glb&program=<name>&object=<name>` | The body is the model's bytes (`Content-Length` required). `name`: a `.glb` (or a self-contained `.gltf`); `program`: lower-case letters, digits, space, dot, dash, underscore (`blender`, `freecad`); `object`: the collection or object name, free text up to 200 bytes (empty: any). `202 {"seq","name","bytes"}`. Errors: `400` not a glTF / missing name, `401`, `403`, `411` no length, `413` over 256 MiB, `415` not a `.glb`/`.gltf`. |

A project's model is linked to a *program* and an *object*: a model that arrives with the same program and the
same object replaces it. A link with an empty object takes whatever that program sends. Use a stable `program`
and `object` for the same thing from one save to the next, and the glTF's node names stable too: the matching
reads them first (Y2).

Repackshot reads glTF/GLB as the importer does (Y-up, metres); the add-on exports with Blender's own glTF
exporter (`export_yup=True`, modifiers applied). USD is not accepted by the endpoint yet.

For the page's side (`GET /api/link/events`, `GET`/`DELETE /api/link/incoming/<n>`, `status`, `enabled`, `rotate`)
see `engine/crates/rt-app/README.md`; they use the page's token and are not for programs.

## Other programs

- **Programs with a Python or scripting interface** (FreeCAD, Rhino's Python, Houdini, Maya, 3ds Max...): export
  glTF in the program's own way on save and call the two routes above. `tools/blender/repackshot_link/link_core.py`
  is the whole client in 100 lines of standard-library Python: copy it, or `import link_core` and call
  `link_core.post(link_core.read_pairing(), glb_bytes, "Housing.glb", "Housing", "freecad")`.
- **Watch a file.** For any program that can export a `.glb` on save and has no scripting, run
  `python watch.py path/to/Housing.glb --program freecad --object Housing` (it is in the add-on's folder, and in
  the zip). It looks at the file once a second, waits for the exporter to finish writing, and posts it every time
  it changes. `--send-now` sends the file as it is first. It needs Python 3.8 and nothing else.
- **A shell.** `curl --noproxy '*' -H "X-Repackshot-Link-Token: $TOKEN" --data-binary @Housing.glb "http://127.0.0.1:$PORT/api/link/model?name=Housing.glb&program=shell"`
  with the port and token read from `pairing.json`.

## Tests

- `engine/crates/rt-app/tests/link.rs` and the unit tests of `src/link.rs`: tokens, hosts, origins, sizes, the
  queue, the pairing file, the off switch.
- `tests/y12-live-links.test.ts`: a model that arrives goes through Y2's replace (one undo, materials kept), the
  link is remembered with the project, Auto-update on and off, the sheet only when unsure.
- `python -m unittest discover -s tools/blender/tests -v`: the add-on's requests and pairing file, its watch mode
  and its registration with `bpy` replaced by a stand-in (no Blender needed).

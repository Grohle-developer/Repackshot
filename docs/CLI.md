# Rendering without a window: `repackshot-cli`, MCP and `rt`

Repackshot renders from the command line too, for automated renders: a batch of
projects at night, a render farm, a pipeline that makes catalogue images, or an
assistant that renders for you. Two programs ship with the Linux package, the
Linux portable, the Windows portable and the Windows installer:

| Program | What it renders | Needs |
| --- | --- | --- |
| `repackshot-cli` | a project (`.repack`), with its own cameras, materials, studio and render settings; or serves that as MCP tools | Node.js 22 or later |
| `rt` (`repackshot-rt` in the Linux package) | an engine scene (`.rsb`, from *Export engine scene* or `repackshot-cli scene`) | nothing |

Where they are:

- **Linux package (`.deb`)**: `repackshot-cli` and `repackshot-rt` on the `PATH`.
- **Linux portable**: `./repackshot-cli` and `./rt` in the folder.
- **Windows portable**: `repackshot-cli.cmd` and `rt.exe` in the folder.
- **Windows installed**: the same two files in the install folder, `%LOCALAPPDATA%\Programs\Repackshot`.

`repackshot-cli` finds `rt` by itself (beside it in the packages). Elsewhere
name it with `--rt <path>` or the `REPACKSHOT_RT` environment variable.

In the desktop application, *Settings ▸ CLI and MCP* shows where they are on
your computer, which Node.js it found, and every command below with your
paths, ready to copy.

## Render a project

```bash
repackshot-cli render bottle.repack -o bottle.png
```

The project's own render settings apply: image size, samples, time, the active
camera. Any of them can be changed for this render:

```bash
repackshot-cli render bottle.repack -o bottle.png --size 3000x2000 --samples 512 --denoise
```

Every camera, or several projects, write one image each into a folder, named
`<project>-<camera>.png`:

```bash
repackshot-cli render *.repack -o renders/ --camera all
```

The output's extension chooses the format: `.png` (default), `.tif`/`.tiff`
(TIFF), `.dng` or `.exr` (OpenEXR: 32-bit linear light with the render's exposure and
the project's image adjustments, the colour space's primaries in the file; it is the film
as `rt` hands it over, so it is not denoised).

| Option | Meaning |
| --- | --- |
| `-o, --output <path>` | the image (or the folder, for several) |
| `--camera <name\|id\|all>` | the camera; default the project's active one |
| `--variant <name\|id\|all>` | the variant of the product; default the look the project was saved with. With `all`, `-o` is a folder: `<project>-<camera>-<variant>.png` |
| `--studio <name\|id\|all>` | a studio saved inside the project (the copies the application's queue kept in it), or `all` of them: one image each. With `--camera all` and `--variant all`, cameras × studios × variants, as the queue makes them |
| `--animation` | render the frames of the project's timeline (its camera track and clips decide the camera and the motion), one image each |
| `--frames <A-B>` | the frames of an animation, 1-based and inclusive: `10-20`, `5` or `30-` (to the end); default all |
| `--fps <N>` | frames per second of the animation (default: the project's) |
| `--name <template>` | the name template: `{project}`, `{camera}`, `{studio}`, `{variant}`, `{output}`, `{date}`, `{n}` (default: the project's own) |
| `--first-number <N>` | the render number `{n}` of the first image (default: the project's next one) |
| `--passes <list>` | pass files beside each image: `alpha`, `depth`, `normal`, `id`, `shadow`, `reflection`, `albedo`, `lightgroups`, or `all` |
| `--pass-format <exr\|png16>` | the format of the passes (default `exr`) |
| `--size <WxH>` | image size in pixels |
| `--samples <N>` | samples per pixel |
| `--max-seconds <S>` | stop after S seconds |
| `--noise <P>` | finish by noise (below): sample until every part of the image is under P percent relative error; `--samples` and `--max-seconds` are the caps |
| `--threads <N>` | render threads (default every core) |
| `--denoise` | denoise the image |
| `--transparent` | transparent background (PNG) |
| `--colour-space <name>` | `srgb`, `display-p3`, `adobe-rgb` (compatible with Adobe RGB (1998)) or `linear` (linear sRGB, 16 bits); default the project's. The image carries its ICC profile; a DNG carries its own colour matrix and takes no other space. `rt` run by itself writes sRGB without a profile |

### Finish by noise

```bash
repackshot-cli render bottle.repack -o bottle.png --noise 1 --samples 2048 --max-seconds 600
```

`--noise <percent>` is the application's *Finish by Noise*: the engine puts its samples where the noise is, in rounds over
8 x 8 blocks, and stops when the relative error of every pixel's mean is under the threshold (0.5 to 5 %; the command says when it
moves a number outside that), when no pixel may take more samples than `--samples`, or when `--max-seconds` runs out, whichever
comes first. The noisiest blocks, usually glass, decide. A project saved with *Finish by ▸ Noise* renders that way
without the option, with its own threshold; `--noise` overrides the number.

It says what it reached, on stderr:

```text
bottle.png: finished by noise at 1 %: 16 to 212 samples per pixel in 18 rounds, every block under 1 % noise (the noisiest block ended at 0.97 %)
bottle.png: finished by noise at 1 %: 16 to 2048 samples per pixel in 31 rounds, stopped at the cap of 2048 samples with the noise still over 1 % somewhere (the noisiest block ended at 1.8 %)
```

and, with `--json`, on stdout (only this): `{ "images": [{ "output", "noise", "cap", "targetMet", "samples": { "min", "max",
"adaptive": { "rounds", "converged", "noisiestPercent" }, "seconds" } }] }`. `min` and `max` are the fewest and the most samples any
pixel got; the engine does not report a mean. `targetMet` is whether the noisiest block ended under the target (the engine's own
*converged* also says so when every block reached the cap). The MCP tool `render_project` takes `noise` and returns the same in
`structuredContent.images`.

Not done: a part-name mask (`--noise-parts`) so that only some regions decide. The engine's criterion has none, and the command
cannot make it without rendering several times with another estimator; see the roadmap, Y15.

### Batches and animations

`--studio`, `--animation`, `--name` and `--first-number` render as the application's render queue does: `-o` is a
folder, and each image is named by the project's name template, as the queue names it (`Bottle_Camera 1_0001.png`; the
format's extension is the project's, and JPEG is written as PNG). A 2 × 2 batch gives four images:

```bash
repackshot-cli render bottle.repack --camera all --studio all --name "{project}_{camera}_{studio}" -o renders/
# renders/Bottle_Camera 1_Warm.png, Bottle_Camera 1_Cool.png, Bottle_Detail_Warm.png, Bottle_Detail_Cool.png
```

An animation writes one numbered image per frame (`Bottle_Detail_0001.png`, ...):

```bash
repackshot-cli render bottle.repack --animation --frames 1-120 --fps 30 -o frames/
```

Each frame's scene is the application's own for that instant (the same `evaluate`: camera walks, camera moves, handheld,
physics recordings, effects), so the frames equal those the application renders. The command line writes the frames and no
MP4 or WebM: the video encoders are the browser's. Join them with any video tool, for example `ffmpeg -framerate 30 -i
"Bottle_Detail_%04d.png" bottle.mp4`.

### Passes

`--passes alpha,depth,normal,id,shadow,reflection` writes beside each image the files the render window writes, with the
same names and numbers: `<image>_alpha.exr`, `<image>_depth.exr`, `<image>_normal.exr`, `<image>_partId.exr` with
`<image>_partId.json` (who each id is), `<image>_shadow.exr` and `<image>_reflection.exr`; with `--pass-format png16`, 16-bit
PNGs (`<image>_depth.png`, ...). `albedo` and `lightgroups` also write EXR files (`<image>_albedo.exr`, `<image>_light1.exr`
and on, one per light group) that the window does not offer. Animation frames carry no passes, as in the window.

`repackshot-cli info bottle.repack` lists the cameras, parts, materials and
render settings (`--json` for scripts). `repackshot-cli scene bottle.repack -o
bottle.rsb` writes the engine scene, for `rt` on a machine without Node.

**What is not there yet.** JPEG textures and backplates render without their picture (the command line has no JPEG
decoder yet; PNG, HDR and EXR are read): the command names each one it could not decode. An image the project saves as
JPEG is written as PNG. An animation is written as numbered images, not as MP4 or WebM (the encoders are the browser's).
Output templates (*Output for*), the render region and the batch's ZIP are the application's; `--studio` offers the
studios saved inside the project, not the application's library. AI post-processing is made from the application.

## Import a model: `repackshot-cli import`

```bash
repackshot-cli import bottle.step -o bottle.repack.json
repackshot-cli import lens.glb --units m --template studio.repack.json --json
```

Reads a model with the application's own importers (STEP, IGES, GLB and glTF, OBJ, 3DM, and the other formats Repackshot
imports) and writes a project that `render`, `scene` and `info` accept. Every body keeps its name from the file (STEP product
names, glTF node names, OBJ groups and objects, 3DM layers and objects); two bodies of one name become `Name` and `Name (2)`,
in the file's order. The project has the application's default materials and studio, the model centred and resting on the
floor, the camera framed: what *Import* does with its defaults.

| Option | Meaning |
| --- | --- |
| `-o, --output <path>` | the project to write (default: `<model>.repack.json` beside the model) |
| `--units <mm\|cm\|m\|in>` | what the numbers in the file are in (default: the file's own, or the size guess the import sheet makes) |
| `--template <project>` | keep that project's studio, cameras, render settings and name; its product is replaced |
| `--json` | print `{ project, format, units, parts, messages }`; each part has `name`, `triangles` and `bounds` (`min`, `max`, world millimetres, Z up) and, when the name was changed to tell it from another, the `fileName` the file gave |

Files next to the model that it names (an OBJ's `.mtl` and textures, a glTF's `.bin`) are found in its folder. STEP and IGES
are read by occt-import-js and 3DM by rhino3dm, as separate files in the app folder (`app/vendor/`, beside `cli/`); a copy of the
command that runs elsewhere finds them with `REPACKSHOT_VENDOR=<folder holding occt-import-js/ and rhino3dm/>`.

## Where each part lands: `repackshot-cli quads`

```bash
repackshot-cli quads device.repack -o quads.json --camera Front --size 1920x1080 --screen-parts Screen,Display
```

For the camera, size and lens of the render (the same scene `render` and `scene` write), writes a JSON with each named part's
projected 2-D bounding box and, for flat parts, the four corners of the part's face, for an interactive simulator that maps a
canvas onto a device's screen with a CSS homography. Pixel coordinates have their origin at the image's top-left corner and
pixel `i` spans `i` to `i+1`: the numbers of a box laid over the image at 0, 0.

```json
{ "camera": { "id": "cam1", "name": "Front" }, "image": { "width": 1920, "height": 1080 }, "projection": "perspective",
  "parts": [ { "name": "Screen", "partIds": [3], "triangles": 12,
    "bbox": { "x": 812.1, "y": 301.7, "width": 301.3, "height": 520.9 }, "onScreen": true, "partlyBehindCamera": false,
    "flatness": 0.004,
    "planar": { "named": true, "sizeMm": [62, 110], "thicknessMm": 0.4, "facing": 0.97,
      "quad": [[812.1, 301.7], [1113.4, 309.2], [1109.8, 822.6], [816.0, 817.1]],
      "contentSize": [300.1, 513.4], "homography": [ ... 9 numbers ... ], "matrix3d": "matrix3d(...)" },
    "visibility": { "visiblePixels": 151200, "footprintPixels": 156900, "fraction": 0.96 } } ] }
```

| Option | Meaning |
| --- | --- |
| `-o <file>` | the JSON to write (default: standard output) |
| `--camera <name\|id>`, `--variant`, `--size WxH` | the render's own camera (default the active one), variant and size (default the project's) |
| `--screen-parts <a,b>` | part names that are screens whatever their thickness |
| `--parts <a,b>` | only these parts |
| `--flat-ratio <R>` | a part whose thickness is at most R of its longest side is flat (default 0.03) |
| `--visibility` | also say how much of each part the engine's part-id pass shows (renders one sample with `rt`) |

`planar.quad` is the four corners of the face towards the camera as a picture: top-left, top-right, bottom-right,
bottom-left, where the picture's up is the model's +Z (the camera's up for a face lying flat), so a device on its side keeps
its screen the right way round. `matrix3d` is the CSS transform for an element of `contentSize` pixels with
`transform-origin: 0 0`; `homography` is the same as a row-major 3 x 3. They are exact for a perspective camera: every point of
the face, not only the corners, lands where they say. A traced lens' distortion and a panoramic camera's curves are not
applied (the JSON's `notes` say so). The studio's own set pieces are not listed.

## MCP: let an assistant render

`repackshot-cli mcp` is a [Model Context Protocol](https://modelcontextprotocol.io)
server on stdio. An assistant that speaks MCP (Claude Desktop, Claude Code and
others) can then look into your projects and render them. Its tools:

| Tool | What it does |
| --- | --- |
| `project_info` | the cameras, parts, materials and render settings of a project |
| `render_project` | renders a project (one camera or `all`) to an image file; a PNG of up to 4 MB also comes back to the assistant, so it sees the render |
| `export_scene` | writes the engine scene (`.rsb`) of a camera |
| `render_scene` | renders an `.rsb` to an image file |

Paths are those of the machine the server runs on.

**Claude Code**:

```bash
claude mcp add repackshot -- repackshot-cli mcp
```

**Claude Desktop** (and other clients configured with a JSON file):

```json
{
  "mcpServers": {
    "repackshot": { "command": "repackshot-cli", "args": ["mcp"] }
  }
}
```

On Windows, or with the portable, give the full path: `"command":
"C:\\Repackshot\\repackshot-cli.cmd"`, or `"command": "node", "args":
["/path/to/Repackshot/cli/repackshot-cli.mjs", "mcp"]`. *Settings ▸ CLI and MCP*
in the application gives both ready to copy, with the paths of your copy.

## Keeping it current

The command line and the MCP server are part of the application: **updating
Repackshot updates them**, and the paths do not change.

| Copy | Where the command is (same after every update) |
| --- | --- |
| Windows, installed | `%LOCALAPPDATA%\Programs\Repackshot\repackshot-cli.cmd` and `...\cli\repackshot-cli.mjs` (the installer replaces `cli\` with each update) |
| Windows or Linux portable | `repackshot-cli.cmd` / `repackshot-cli` and `cli/repackshot-cli.mjs` in the folder. *Settings ▸ Updates* swaps them in place, in the same folder (a new download is a new folder: see below) |
| Debian, Ubuntu (`.deb`) | `/usr/bin/repackshot-cli` and `/opt/repackshot/cli/repackshot-cli.mjs` (a new `.deb` replaces them) |

**It tells you when it is behind.** Each command looks, at most once a day, whether
a newer Repackshot exists (the same release feed as *Settings ▸ Updates*; it sends
nothing about you or your projects) and, if so, prints one line on **stderr**:

```text
repackshot-cli: Repackshot 0.2.12 is available (this is 0.2.11). Update in the app: Settings > Updates, or download it from https://github.com/...
```

It never goes to stdout, so `--json` output and the MCP protocol are untouched; it never
delays a command (2 seconds at most, once a day; offline it says nothing); and it is off with
`--no-update-check` or the environment variable `REPACKSHOT_NO_UPDATE_CHECK=1`. In the language
of `REPACKSHOT_LANG` or `LANG` (English or Spanish). The MCP server gives the same notice to the assistant (in the
`instructions` it returns at `initialize`, and as a log notification) and on stderr.

**A copy that is old.** Each time the application starts it writes where it is (`install.json`,
in `%LOCALAPPDATA%\Repackshot` or `~/.local/share/repackshot`: its version and the path of its
`cli/repackshot-cli.mjs`). An older `repackshot-cli` that finds a newer install there says so:
*"this copy is 0.2.11, but Repackshot 0.2.15 is installed at ..."*. By default it also **hands
over**: it prints `repackshot-cli 0.2.11: forwarding to the installed 0.2.15 at ...` on stderr and
runs the newer one with the same arguments, input and output, and its exit code, so a path
registered long ago (an old portable folder, an MCP registration) runs the current version. It
never hands over to an equal or older version, to a script that is gone, or twice in a row.
`--no-forward` or `REPACKSHOT_NO_FORWARD=1` keeps the copy you started, which then only says where the
newer one is. (A copy that predates this feature, such as 0.2.0, can only be re-pointed by hand.)

**Re-pointing an old registration** (a portable folder with a version in its name, or a
copy you downloaded once) at the current one:

```bash
claude mcp remove repackshot
claude mcp add repackshot -- node "<install folder>/cli/repackshot-cli.mjs" mcp
```

and, for a JSON file (Claude Desktop and others), change `command`/`args` to the same path.
*Settings ▸ CLI and MCP* shows the exact lines for the copy you are running. For scripts, change
the path of `repackshot-cli` (or of the `.cmd`) to the installed one; with the installed copy
or the `.deb` it never changes again.

## `rt`

`rt <scene.rsb> -o <image> [--samples N] [--size WxH] [--max-seconds S]
[--threads N] [--denoise]` renders a scene exported from Repackshot (*Export engine scene (.rsb)*, in
the command search). `rt --help` lists everything; the same scene with the same seed
gives the same pixels on any machine and with any number of threads.

## `rt-bench`

`rt-bench` measures the engine's ray throughput on the example part and on a displaced sphere of about a million
triangles (BVH build time; coherent and incoherent closest-hit and any-hit rays), and reports Mrays/s in total and
**per thread**, so two machines, or two builds, compare:

```bash
cargo build --release -p rt-cli      # in engine/
engine/target/release/rt-bench --rays 10000000 --threads 8
```

`--help` lists `--triangles`, `--isa` (scalar, sse2, avx2, neon, simd128) and `--width` (the BVH's). The figure is for
reading, not a gate: renders do not depend on it.

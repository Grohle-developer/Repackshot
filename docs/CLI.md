# Rendering without a window: `repackshot-cli`, MCP and `rt`

Repackshot renders from the command line too, for automated renders: a batch of
projects at night, a render farm, a pipeline that makes catalogue images, or an
assistant that renders for you. Two programs ship with the Linux package, the
Linux portable and the Windows portable (not yet with the Windows installer):

| Program | What it renders | Needs |
| --- | --- | --- |
| `repackshot-cli` | a project (`.repack`), with its own cameras, materials, studio and render settings; or serves that as MCP tools | Node.js 22 or later |
| `rt` (`repackshot-rt` in the Linux package) | an engine scene (`.rsb`, from *Export engine scene* or `repackshot-cli scene`) | nothing |

Where they are:

- **Linux package (`.deb`)**: `repackshot-cli` and `repackshot-rt` on the `PATH`.
- **Linux portable**: `./repackshot-cli` and `./rt` in the folder.
- **Windows portable**: `repackshot-cli.cmd` and `rt.exe` in the folder.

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
(TIFF) or `.dng`.

| Option | Meaning |
| --- | --- |
| `-o, --output <path>` | the image (or the folder, for several) |
| `--camera <name\|id\|all>` | the camera; default the project's active one |
| `--variant <name\|id\|all>` | the variant of the product; default the look the project was saved with. With `all`, `-o` is a folder: `<project>-<camera>-<variant>.png` |
| `--size <WxH>` | image size in pixels |
| `--samples <N>` | samples per pixel |
| `--max-seconds <S>` | stop after S seconds |
| `--threads <N>` | render threads (default every core) |
| `--denoise` | denoise the image |
| `--transparent` | transparent background (PNG) |
| `--colour-space <name>` | `srgb`, `display-p3`, `adobe-rgb` (compatible with Adobe RGB (1998)) or `linear` (linear sRGB, 16 bits); default the project's. The image carries its ICC profile; a DNG carries its own colour matrix and takes no other space. `rt` run by itself writes sRGB without a profile |

`repackshot-cli info bottle.repack` lists the cameras, parts, materials and
render settings (`--json` for scripts). `repackshot-cli scene bottle.repack -o
bottle.rsb` writes the engine scene, for `rt` on a machine without Node.

**What is not there yet.** JPEG textures and backplates render without their
picture (the command line has no JPEG decoder yet; PNG, HDR and EXR are
read): the command names each one it could not decode. Animations, render
passes, the queue's batches and AI post-processing are rendered from the
application.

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
["/path/to/Repackshot/cli/repackshot-cli.mjs", "mcp"]`.

## `rt`

`rt <scene.rsb> -o <image> [--samples N] [--size WxH] [--max-seconds S]
[--threads N] [--denoise]` renders a scene exported from Repackshot (*Export engine scene (.rsb)*, in
the command search). `rt --help` lists everything; the same scene with the same seed
gives the same pixels on any machine and with any number of threads.

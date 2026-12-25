# Changelog

Each version lists what it brings, grouped by area. In parentheses, the
roadmap phase (`ROADMAP.md`) each line comes from.

## Unreleased

## v0.2.16 — 2026-12-25

### Rendering

- **The graphics card denoises its own images (G20).** With *Render with ▸ GPU* the card made the picture and the CPU cleaned it, in the view and at the end of each Render. Now the card does both: a denoise of a 1920 × 1080 view takes a few hundredths of a second on a GeForce RTX 5070 Ti and the CPU is left free. The filter is the same as the CPU's and gives the same picture. If the card has no room for it, the CPU does it as before.
- **The passes made by the graphics card are right behind smoke, fog and drops on the front glass (G20).** The part, material, normal and depth passes had wrong pixels there, up to 9 % of the image. The strands' material was missing from its pass.
- **Stretched parts and copies are shaded on the card as on the CPU (G20).** On a smooth part scaled more along one axis than another, the card's normals were slightly off.
- **Scattered copies and motion blur are the graphics card's with any material (G19).** Every material of the catalogue has rounded edges, and with them the card left to the CPU any scene with *Scatter* and any animation frame with a part in motion blur. Now the card draws them, rounded edges, wear and all, and the picture is the CPU's.
- **Images, labels, wood, cloth and node materials turn with a part in motion blur on the card (G19).** On a part without rounded edges they were read where the part was when the shutter opened, so the pattern slid over it. The CPU's picture was right.
- **The graphics card is no longer given up (G18).** Some things made Repackshot leave the graphics card aside until it was closed, usually without a word: an animation frame with nothing in it over a transparent background, a render too large for the card's memory, a driver that was restarting, a card that was not ready when the program opened. Now an empty frame is just a picture; an image that does not fit goes to the CPU by itself and the next one is the card's again; a card that fails is tried again a few seconds later, and at once when you press *Render*; and one that was not there, or was lost, is asked for again without restarting. If the driver resets in the middle of a render, the render waits for the card and starts again on it.
- **Each result says who rendered it (G18).** The result's viewer shows the name of the graphics card or *CPU*, and why the CPU made it when there was a card for it. The viewport's meter names what keeps a scene on the CPU with *Automatic* too, not only with *GPU*, and two of the reasons that were blank have their words. The log (*Settings ▸ Desktop ▸ Logs*) now tells which card is used, what failed and who made each render.
- **The graphics card aims the sky's light through a room's windows too (G16).** With *Render with ▸ GPU*, a room lit by the sky through its windows (the windows whose *Lets light in* is on) kept the noise of the whole sky while the CPU's picture was already smooth. The card now draws the sky's light samples through the windows as the CPU does, with the same weights, so the two pictures are equally bright and, at the same samples, equally grainy: in a test room with two windows the card's noise went from 1.7 times the CPU's to the same. A scene without a room renders exactly as before.
- **A point light's highlight on very smooth glass is right on the card.** The notes of 0.2.14 and 0.2.15 said it was a little dimmer than the CPU's. It was the noise of one render: measured over sixteen, the two agree (G16).

## v0.2.15 — 2026-12-24

### Rendering

- **Full on the graphics card works again, and starts in seconds (G17).** With *Render with ▸ GPU* (and *Automatic*) the card had to compile a program of several thousand lines before the first image, and since the last versions that took minutes: with the native engine nothing was drawn in *Full* meanwhile, and in most sessions the card never got to render. The program is now written for what the scene has, and compiles in seconds the first time; from then on it is kept on disk and the card draws about two seconds after the application opens.
- **Nothing waits for the card (G17).** While it gets ready for a scene, the first time only, the CPU shows the view and the meter says so; the view goes over to the card by itself. A Render waits for it and says so.
- **A card that fails is not given up for the whole session (G17).** A scene that does not fit in the card's memory is the CPU's, and the next one is tried on the card again; after a driver reset or the computer's sleep the card is opened again.

## v0.2.14 — 2026-12-18

### Rendering

- **Glass and caustics come out clean sooner on the graphics card (G15).** With *Render with ▸ GPU* the caustics under a glass and the glass itself used to be grainier than the CPU's after the same time, even though the card made more samples. Two things caused it, and both are fixed. The card drew its random numbers from a plain random stream, where the CPU engine spreads each pixel's samples evenly (Sobol points): for the same number of samples the card's picture had 2 to 14 times the noise of the engine's. It now uses the engine's own sample pattern, and at the same samples the two are equally clean. And the light gathered at a bright focus was read one photon at a time, as a chain, so the few pixels at the focus kept the card waiting: the photons are now sorted by place and read side by side, and the card traces many samples' photons at once. On a glass ball under a small light the card used to be twice as grainy as the CPU after 10 seconds; it is now half as grainy after 10 or 30 seconds, and its picture at 30 seconds is cleaner than its picture at a minute was. The pictures are the same as before, on average.
- **Point lights and spots throw caustics (G15).** A point light, a spot or an IES light now sends caustic photons through glass and off polished metal, as panels, discs and suns did: a point light with no size used to throw no caustic at all under a glass, and a small spot's was grainy. A spot's cone shapes its caustic. *Caustics ▸ Automatic* now also turns on for a small point light or spot. A light with a profile, a gobo, weights or links still leaves its caustics to the path tracer.
- **Path guiding (K5).** *Render ▸ Advanced ▸ Path guiding* (*Automatic · On · Off*): before the image, the renderer learns where the scene's light comes from and then sends its rays there. Only *On* guides: for now *Automatic* renders without guiding in every kind of scene, and says so; the live viewport is never guided, and a project saved with an earlier version keeps it off and renders as it did. It gives the same picture with other noise: in the test room lit through one window it is as clean as before at the same samples, not cleaner (the window's light was already aimed at since K4), and the learning adds a little time. The graphics card renders guided scenes as before, unguided.
- **Rooms lit through their windows render with far less noise (K4).** The windows of a *Room* (and, in the *Interior* scene type, the panes the program recognises in an imported room) were already marked as the openings the sky comes in by; the renderer now aims the sky's light samples through them instead of all round the sphere, where inside a closed room nearly all of them met a wall. In a room lit by the sky through one window the noise at 64 samples falls to about a fifth (a third at equal time), and the picture is the same: only the noise changes. A window's *Lets light in* switch in the Room section is what marks it. The graphics card renders these rooms as before, with the old noise, for now. A scene without a room renders exactly as it did.

### Interface

- **The interface never zooms as a web page (Y18).** Pinch, double-tap, Ctrl + wheel, a trackpad pinch, Ctrl + / - / 0 and Safari's gestures no longer scale the interface, in the Android app, the desktop window, a browser tab and the installed web app. The viewport, the UV editor and the image viewers keep their own zoom exactly as before.

## v0.2.13 — 2026-12-15

### Brush

- **The brush follows the surface (E7c).** The stamp now lies on the part under the pointer, turned by the surface's normal, as in Nomad Sculpt: the same size on the surface from any angle, no stretching at a grazing angle, and never painting through a thin part to its back. Its cursor is a ring on the surface (a circle where the part faces you, an ellipse where it turns away). *Brush orientation* in the brush panel and in *Settings ▸ Preferences ▸ Viewport and navigation* switches back to *Screen*, the first brush.
- **The brush paints in the frame it is dragged, on a tablet too (E7c).** A stroke used to rebuild the part's material and bake it again for every frame, so the view stalled, showed the whole part tinted for a moment and sometimes never showed the effect. In *Fast* a painted layer is now drawn over the part directly and updated a few rows at a time; the stroke is one undo step, the radius in pixels follows the camera, and a long session no longer fills the tablet's memory. *Full* and the renders are drawn as before.
- **A layer left nearly transparent says so.** If a layer's opacity is under 25 % the brush panel says what you paint will hardly show, and a swipe up or down over the panel's sliders scrolls the panel instead of moving the slider.
- **The brush's paint layers are in the scene tree (E7c).** Each effect or material layer you paint is a row under its part, with its name, what it is and an eye like any other row: hide it and its paint goes from the view and from the renders (it is kept; show it and it is back). Click a row to paint on that layer, double click to rename it, and use the menu to move it up or down or delete it; each is one undo step.

### Rendering

- **The denoiser sees through glass (E15).** Behind a lens, a window or a bottle, what is seen through the glass (a label, the inner elements of a lens) used to be smeared by the denoiser, which only knew the glass's own colour and shape there. With **Advanced ▸ Denoise ▸ Guide through glass** (on in a new project, off in a saved one, so old renders denoise as they did) the denoiser's guides follow the reflection or refraction a smooth glass or mirror takes, up to 32 events, to the first surface that is not one, with the light the glass lets through: the detail behind the glass stays sharp, in the render and in the Full viewport. On a pane of glass over a striped label the error against a long render drops about sevenfold, and the stripes keep 96 % of their contrast (79 % before). The albedo and normal passes the AI post-processing receives are not changed. Where nothing but the environment lies behind the glass, the guides are what they were.

- **Glass and mirror bounces are counted apart, and glass is no longer "indirect" (E14).** The renderer used to end a path after 8 bounces of any kind and to cap the light that had bounced twice, so the inside of a lens (twelve glass surfaces or more between the front and the iris and back) came out black, and anything seen through two panes lost its highlights to the clamp. *Render settings ▸ Quality ▸ Advanced* has a new switch, **Count glass apart**, with **Glass and mirror bounces** (Auto: 24 in Draft, 48 in Preview, 64 in Final) beside **Diffuse bounces** (the old *Max bounces*). A smooth glass or mirror event, or one of a lobe as sharp as roughness 0.15, spends the first budget and everything else the second; the path ends when either is spent. The *Indirect clamp* now leaves alone light that only crossed and reflected off glass and mirrors (camera, glass, glass, light), and keeps cutting light that touched a matte or glossy surface on the way. It is **on in a new project and off in every project saved before this version**, which renders exactly as it did; switching it is one undo step. The graphics card does the same, and the two agree. A project from this version carries the new field, which an older engine ignores.

### Scene

- **Add a lens from a prescription (O7).** *Add ▸ Lens ▸ Lens (from a prescription)…* builds a camera lens as a product to photograph, element by element, in real size: pick one of the public prescriptions (the double Gauss, the retrofocus, the triplet and ten more; not the mirror lens or the anamorphic adapter), scale it by its focal length or by the front element's diameter, and choose what its barrel has. Each glass element is a part with its two spherical surfaces cut at the prescription's aperture and an inked black edge (no bright rings of total internal reflection); cemented doublets share their surface and refract at the ratio of their two glasses; the iris is a polygon of 5 to 12 black blades at an f-number you set, and the baffles and the tube are black. The glass is the plain lens element or, switched on, the multicoat, each with its own refraction index. The lens lies on the floor, front towards the camera, named element by element (*L3 (doublet rear)*) in your language, and goes in and out as one undo step. A sheet of a double Gauss under a strip softbox is in the gallery.

## v0.2.12 — 2026-12-15

### Command line and MCP

- **The command line tells you when Repackshot has a newer version (Y17).** Each `repackshot-cli` command (and the MCP server when it starts) looks, at most once a day and with a short time limit, whether a newer release exists, and says so in one line on stderr: the version, and how to update (*Settings ▸ Updates* in the app, or the release page). It never touches stdout (`--json`, the MCP protocol), never delays a render, says nothing offline, and is turned off with `--no-update-check` or `REPACKSHOT_NO_UPDATE_CHECK=1`. The MCP server hands the same notice to the assistant inside the protocol (in its instructions and as a log notification).
- **The command line and the MCP server now come with the Windows installer (Y17).** `repackshot-cli.cmd`, `cli\` and `rt.exe` are installed beside the program, at a path with no version in it, and every update replaces them with the rest of the app, so what you or an assistant registered keeps working and runs the new version. The same holds for the portable folders (updated in place) and the Debian package. Each time the app starts it records where it is installed, so an older copy of the command line (an old portable folder, say) can tell you where the newer one is. *Settings ▸ CLI and MCP* now shows the paths on a Windows install too. How to re-point an old registration is in `docs/CLI.md`.
- **An older command line hands over to the newer installed one (Y17).** When the app has recorded a newer install, an older `repackshot-cli` (and the MCP server started from it) says so on stderr and runs the newer one with the same arguments, input and output and its exit code, so an old registered path runs the current version. `--no-forward` or `REPACKSHOT_NO_FORWARD=1` turns it off.
- **`repackshot-cli import`: a model to a project, keeping the names of its parts (Y14).** `repackshot-cli import bottle.step -o bottle.repack.json` reads STEP, IGES, GLB and glTF, OBJ, 3DM and the other formats the application imports, with the application's own importers, and writes a project in which every body keeps the name the file gives it (STEP product names, glTF node names, OBJ groups and objects, 3DM layers and objects), with the default materials and studio. Two bodies of the same name are told apart (`Lens`, `Lens (2)`). `--units mm|cm|m|in` says what the numbers are in, `--template <project>` keeps another project's studio, cameras and render settings, and `--json` lists each part with its name, triangle count and bounding box, so a pipeline can match parts by name instead of by shape. It needs no browser, and the STEP and IGES reader is still the separate LGPL library, loaded from the app folder.
- **Finish by noise from the command line (Y15).** `repackshot-cli render project.repack -o image.png --noise 1 --samples 1024` renders with the application's *Finish by Noise*: the engine puts the samples where the noise is and stops when every part of the image is under 1 % relative error, at most 1024 samples per pixel (and `--max-seconds` as a time cap). The command says how many samples the image reached (the fewest and the most any pixel got, the rounds, and the noise of the noisiest block, and whether it stopped at the cap with the noise still over the target), on stderr and, with `--json`, as data; the MCP `render_project` tool takes `noise` and returns the same. A project saved with *Finish by Noise* now renders the same way from the command line as in the application.

### Environments

- **Pins on the environment (W1).** The *Environment* section has a **Pins** editor: soft **discs**, **rectangles** and **strips** of light painted on any environment (the studio dome, a flat colour, the sky or an HDRI), each with its position (azimuth and elevation), intensity in stops, colour temperature, size and soft edge. The render evaluates them **exactly**, where they are, instead of baking them into a picture: a 2° pin is as sharp as its edge asks for at any size of image, and the renderer aims its samples at them, so a small bright pin does not make the picture noisy. They turn with the environment's rotation. The Fast preview shows them baked into its environment, and the graphics card renders them too. An unrolled preview of the environment shows the pins, and each can be dragged on it (or moved with the arrow keys); up to 16 pins.
- **Place highlight (W1).** In a pin's controls, *Place highlight* and then a click on the product put the pin where the environment is reflected at that point, seen from the camera (the camera's ray mirrored about the surface's smoothed normal, as *Place by reflection* does for a light). One undo step each.
- **Pins in the saved environment (W1).** *Save the environment as a file* now includes the pins, painted on the panorama.
- **`repackshot-cli quads`: where each part lands in the image (Y16).** `repackshot-cli quads device.repack -o quads.json --screen-parts Screen` writes, for the camera, size and lens of the render, each named part's 2-D bounding box and, for flat parts (screens, displays: detected by flatness, or named), the four corners of the face in pixels, in the order of a picture (top-left, top-right, bottom-right, bottom-left), with the homography and the CSS `matrix3d` that put a canvas on it, for an interactive simulator that maps a screen onto a device. The numbers are those of the render itself (lens shift and the camera's frame included): the pixels of the part in the part-id pass are inside its quad. `--visibility` also says how much of each part something else hides.

### Lights

- **Direct and Orbit placement for lights (L10).** Next to *Place by reflection*, the light's inspector has two more ways to put a light. **Direct** (it replaces *Place on surface*): click a point of the product and the light goes to face it head on, along the surface's *smoothed* normal (averaged over a small neighbourhood, so a faceted CAD part does not throw it off), at the distance it had. A part in the way pushes the light in front of it, and a message says so. **Orbit**: drag on the viewport, with the mouse, a pen or a finger, to carry the light around the product keeping its distance and its aim; click a part to orbit that point instead. Each has its hint over the viewport, is one undo step, and `Esc` ends it.
- **Keep exposure (L10).** Each light has a *Keep exposure* switch: moving the light, bringing it nearer or farther from its aim or resizing it changes its power to keep the exposure it makes there (double the distance, four times the power), so dragging a light away no longer darkens the picture. Off by default; a sun has no distance, so it does not have it.
- **The shape of a light: a profile, gobos, flags and reflectors (L11).** A light has a new section, *Shape of the light*. A panel takes a **feather** (its edge fades), a **hot centre** (the rim dims against the middle), **barn doors** (the beam is cut at an angle across each axis, hard or soft) and an **egg-crate grid** (only what leaves the cells within its angle gets out); a spot takes the hot centre. They only ever take light away from the bare light, so a light's power stays what the meter says it is, and the same numbers come out of next-event estimation and of the rays that find the light. A **gobo** is a mask the light projects: choose one of the twelve patterns of the catalogue (windows, blinds, leaves, dots, lines, a burst, a soft breakup) or import an image of your own (white lets light through), then its width, how far in front of a panel it stands (a big panel softens it, as a real one does), its turn and its softness. Under *Flags and reflectors*, four buttons place a **flag** (black, between the light and the product), **negative fill** (a big black card at the side), a **bounce card** (white) and a **silver reflector** on the far side: ordinary parts of a card material, hidden to the camera, so they still block or bounce the light and show in reflections; light linking can say they cut one light and not the rest. The full engine, the renders and the graphics card draw all of it; the Fast preview draws a spot's gobo as a projected map and says that the rest is an approximation. A new optional scene-file section, `LMOD` (feature bit 27). Off costs nothing: a scene whose lights have no shape renders bit for bit as before.

### Materials

- **Real fuzz on woven fabrics (M5b).** A woven fabric has three new controls, *Fuzz*, *Fuzz length* and *Fuzz lean*, and with them real fibres stand off its threads, so that the silhouette and the glow at grazing angles read as velvet, flannel, felt, a peach or a tennis ball and not only as a sheen. The fibres are the strands of *Strands* (S8), generated from the fabric's own numbers over the parts that wear it: the density, the length and how far they lie over are the fabric's, the colour is the fabric's own, a little lighter. The page keeps them short and bounded: a part grows at most 60,000 fibres and the scene 120,000, and the fibres thin out with distance (a fibre shorter than a quarter of a pixel is not drawn; the fibres of a farther view are always among those of a nearer one, so nothing pops when the camera moves) while the fabric's sheen, which is what unresolved fibres look like, comes back to take their place; near, the fibres replace up to half of it. Four new fabrics in *Materials ▸ Fabric* show it: *Velvet*, *Flannel*, *Felt* and *Tennis-ball felt* (the older *Velvet* and *Felt* keep their keys and their look). A fabric with *Fuzz* at 0, which is every fabric of before, is drawn as it was, bit for bit. The Fast view shows the sheen alone and says so in the status bar; Full and Render draw the fibres, on the graphics card and on the processor alike. Velvet, felt and flannel are short, dense piles (0.4 to 0.65 mm), the tennis-ball felt a longer one. A fuzzy fabric that fills the picture takes several times longer a sample than the same fabric bare (a patch or a distant part, a fraction more): keep the fuzz short, which the controls do.
- **Thin-film coatings (M7).** A material can now have a **coating**, a real thin film like the coating of a camera lens, and not a tinted disc faking one. In the inspector of a standard or glass material, *Coating* offers *Anti-reflective multicoat*, *Single-layer anti-reflective (MgF₂)*, *Dichroic (cyan reflector, red-cut)* and *Custom film* (with its thickness in nanometres and, for a custom one, its index). The film tints the reflections by interference, and the tint changes as you look at the surface from another angle: the multicoat designed at 620 nm reads magenta head on and green leaning over. On glass it also takes from the reflection what it gives to the light that goes through (about 1 % reflected instead of 4.3 %, nothing gained or lost). The Full engine and renders draw it, on the CPU and on the graphics card; the Fast preview shows it with three.js's own iridescence, one layer, as an approximation. (An older engine skips it and draws plain reflections.)
- **Fifteen presets for optics and electronics (M7).** *Glass*: *Multicoated glass (magenta and green)*, *Amber multicoated glass*, *Blue multicoated glass*, four *Lens elements* (violet, green, amber and blue tints, index 1.62 to 1.7) and *IR-cut glass (cyan reflection)*. *Other*: *Silicon sensor* (its film gives it a violet and rainbow sheen: it no longer reads black head on), *Black flock*, *Black ceramic*. *Plastic*: *Dead-front black acrylic*. *Metal*: *Satin gold*. *Wood*: *Oiled walnut*, a darker walnut than *Walnut*, which keeps its look. *Emitter*: *LED flash* (the cool LED at 1500). And a lighting setup, *Product ▸ Macro, mount view*: a small fill almost on the camera's axis that lets you see into a lens mount.

### Interface

- **The viewport's toolbar can stand on the left.** *Settings ▸ Preferences ▸ Viewport and navigation ▸ Toolbar position* has *Top* (as it was) and *Left*: the viewport's tools (select, orbit, move, scale, zoom, the brush, views, guides, Zones, Meter, lock…) become a column down the left edge, as in most 3D applications, with the same icons, tooltips and shortcuts. The camera chip stays at the top right, the cards and the banners leave room for the column, it scrolls with a soft fade when the window is low, and on a touch screen its buttons stay 40 px high. The choice takes effect at once and is kept.
- **The brush's controls no longer cover the part you paint (E7c).** At low sizes (a small tablet, a laptop with a large interface size) the brush's toolbar sat over the middle of the picture, on top of the part being painted, and its rows were hard to read. The controls now live in a panel beside the picture (where the inspector is when both side panels fit, next to it otherwise), in three numbered steps: *What to paint* (the layer, an effect or a material), *The brush* (paint or erase, radius, softness, strength, symmetry, pressure) and *Paint on the part*. *Done* (or `Esc`) is always at the top, and an arrow folds the panel to a slim strip. A one-line chip over the viewport says where it paints and how to leave. On a touch screen one finger paints and two fingers move the view (a pinch no longer leaves a mark), and the panel's buttons, switches and selects are 40 px high.

## v0.2.11 — 2026-12-14

### Rendering

- **Strands: hair, fur, grass and fuzz (S8).** A part has a *Strands* section: fibres grown over its surface, as settings and not as parts. Density and limit, a minimum distance between roots, length and its variation, thickness and how much thinner the tip is, how far the strands lie over from the surface and which way they are combed, how disordered, curled and clumped they are, how stiff (the tips droop by what the stiffness does not hold up), the fibre's colour and sheen, and a seed; five presets in a photographer's terms (*Short fur*, *Grass*, *Fuzz*, *Brush bristles*, *Long hair*). Each strand is a chain of cubic Bézier segments, a curve primitive of the render engine with its own BVH (a segment is cut into capsules and tested from the ray's closest approach, so a fibre 0.02 mm wide is hit true from 500 mm away), shaded by a fibre's lobes (Marschner's reflection, transmission and internal reflection, with the energy-conserving longitudinal term and the cuticle's tilt; a fibre that absorbs nothing gives back all the light it gets). *Fast* draws the strands as lines and says it is an approximation. The graphics card traces the strands too (the same capsule test, the BVH among the triangles, the same fibre lobes), up to a million segments and without the section view, the two cases the CPU keeps. A new optional scene-file section, `STRN` (feature bit 25). Off costs nothing: a scene without strands renders bit for bit as before.

### Fixes

- **Android: the native engine is reachable at last.** The engine's answer to the browser's preflight of a call carried its permission header twice, and a browser refuses that: the Android app's page could never call its own engine, whatever else was fixed around it. Found with the new Android test bench, which reads the app's browser console from inside an emulator.

## v0.2.10 — 2026-12-14

### Fixes

- **Android: the page can reach the app's native engine.** The engine started, but the page (served over https) was not allowed to call it over plain http on the device itself; the app now allows exactly that and still refuses plain http anywhere else. The first request gets a few tries while the engine opens its port, and if it still fails, *Settings ▸ Render engine* adds whether the engine is running and what the app's browser logged about the request.
- **A graphics card that computes a wrong image falls back to the CPU and says why.** On an Android tablet the GPU render stayed grey. An image from the card with values that are not numbers, or with nothing in it after its samples, is now refused: the CPU renders, and the meter says why the card failed.

## v0.2.9 — 2026-12-14

### Physics

- **The liquid's options (S10).** A liquid's *Liquid* section has three new controls. **Surface** ▸ *Smooth* builds the liquid's skin with kernels that follow the particles' neighbourhoods (the anisotropic reconstruction of Yu and Turk, 2013): a pool at rest loses the faint ripple of the particles, a film one particle thick stays where the standard surface lost it, and the volume stays within about 5 % of the particles'. **Thickness** and **Surface tension** multiply the preset's viscosity and surface tension (0.1 to 10 times, and 0 to 4 times): honey that pours like syrup, water that beads or does not. A liquid without them is exactly what it was. A run already recorded keeps the look it was made with: press *Start* to record it again with a new setting.

### Materials

- **Woven fabrics, thread by thread (M5a).** Eight new fabrics in *Materials ▸ Fabric* (*Woven poplin*, *twill*, *denim*, *satin*, *panama*, *herringbone tweed*, *jersey* and *gabardine*) in which the render engine weaves every thread at its real size, as a weave diagram says: plain, twill 2/1 and 3/1, five-harness satin, basket, herringbone, knit and gabardine. Each fabric has its own warp and weft thread counts per centimetre, the width of a thread, the twist of its yarn, the roughness of its fibres, how wide the highlight on a thread is (a round one, or the narrow band across the thread that makes satin look like satin), the **sheen** of the fibres at grazing angles in the colour of the thread, and **fraying** (a share of the crossings turn paler, rougher and flatter). The highlight turns with the weave: across the warp where the warp is on top and across the weft where the weft is, and the twist of the yarn turns it a little further, the warp's way and the weft's the other way. It works in the render engine and on the graphics card (they agree to a fraction of a percent), and in the Fast view as the mean colour of the weave with its sheen and its fibre roughness. The simple cloth of before (*Cotton*, *Denim*, *Satin*…) stays as it was. Not done: the weave is not drawn under a wear layer (the wear draws the flat colour), and the real fuzz of loose fibres is a later phase. A new `FEATURES` bit for the engine and nothing else in the file format: a project without woven fabrics renders bit for bit as before.

### Fixes

- **A side panel's width follows a finger.** On a touch screen, dragging the edge between a panel and the viewport was taken by the browser as a scroll and stopped after a few pixels; it now follows the finger, the handle is finger-wide, and a grip in the middle of the edge shows it can be dragged (once focused, the arrow keys move it too).
- **The interface no longer collapses onto itself on tablets and narrow windows.** On an Android tablet the viewport's toolbar ran under the camera chip (a button was hidden behind it), the last scene tab was cut off, the inspector's *Faces* segment was clipped and the cards at the bottom of the viewport could sit on top of one another. The toolbar now scrolls sideways beside a chip that keeps its place, the top bar's middle group does the same, the scene tabs fall back to icons when the five names do not fit (and open at the current one), the level selector shortens a segment instead of clipping the next, the viewport's cards drop their details when there is no room, and on a touch screen the bar, the panel heads and the toolbar are 40 px high. A browser test checks twelve screen sizes in both languages.

## v0.2.8 — 2026-12-13

### Fixes

- **Android: why the native engine is not there, readable on the tablet.** When the app's own engine does not answer, *Settings ▸ Render engine* now says why in a line of text under the engine choice; before, it was only the tip of a disabled option, which a touch screen never shows.
- **The aintfilm film plugin downloads again.** Its package was missing from the release the plugin list points to; it is there now, the same file the list pins by size and `sha256`.

### Rendering

- **Rendering across computers (Y13).** The desktop version of Repackshot on other computers of your network can render tiles of your pictures. On each helper, *Settings ▸ Render engine ▸ Help other computers render* (off until you turn it on) shows its address and a pairing code; on the computer that renders, *Render with paired computers* takes that address and code, and the queue shares the tiles of each picture with the computers you paired and renders the rest itself. The picture is the same bits as one computer makes alone (a helper that drops out only makes it slower). Every request is signed so nothing can be changed or repeated, only your local network is ever connected to, nothing is found by itself and no web page can use it; but **the project travels unencrypted** on your network, so use it on a network you trust. Renders that finish by time or by noise, and scenes with caustics, are still made on one computer (`docs/NETWORK-RENDER.md`).
- **Smoke and steam (S6).** Three new *Ambient* effects, *Steam from a cup*, *Rising smoke* and *Soft mist plume*: a gas simulated once and rendered as a medium that every light lights, in the render engine and on the graphics card. The engine has its own solver (Stam's stable fluids with buoyancy and vorticity confinement, deterministic: the same smoke on every machine and with any number of threads) that you start with **Bake** (progress, cancel, one undo step; 64 cubed takes a few tens of seconds in the browser, 96 cubed a minute or two). The knobs are in a photographer's terms: *Amount* (live, no new bake), *Rise*, *Swirl*, *Fade*, where it starts (the top of a part you pick, or a point), *Freeze at*, and under *Advanced* the grid (48, 64 or 96), the box, the length and the colour. The baked frames are saved with the project and an animation plays them with its playhead. A bake that no longer matches the numbers still shows and says it needs a new bake. *Fast* draws the frame as soft points and says it is an approximation. Not done: fire and glowing smoke, smoke that collides with the parts, reading a `.vdb`. A new optional `SMOK` section (written only for a baked smoke); a project without one renders bit for bit as before.
- **Volumes: haze, light shafts and ground fog (S5).** The three *Ambient* effects that said *coming soon* are real: the air of the set, lit by every light, in the render engine and on the graphics card. *Haze* is a thin medium through the whole set, *Light shafts* a denser and more forward one (the beams appear where something blocks the light: behind a window, around the product), and *Ground fog* a layer whose density falls off with height over the floor. Density, scatter colour, forward glow, the fog's height and where it fills, one undo step each, saved with the project. They work with glass, with the solids' own media and with the shadow catcher; volume caustics (light that reaches the air after a glass) are not done. *Fast* draws haze and fog as a plain fog and no shafts, and the status bar says so. A new optional `VOLM` section (written only when a volume is on); a project without one renders bit for bit as before.
- **Scatter (S1).** A part has a *Scatter* section: another part copied over its surface or through its volume, in its thousands, as settings and not as parts. Density and limit, a minimum distance between copies (Poisson-disc), a size range and stretch, how far the copies follow the surface, a random tilt and spin, a height and a shake, a seed, and five presets (*Scatter on surface*, *Scatter in volume*, *Pebbles*, *Sprinkles*, *Petals*). One undo step each; the project saves the numbers and makes the same copies again when it opens. *Fast* draws them as one instanced mesh; the engine and the graphics card keep the mesh once and a compact pose for each copy (a new optional `SCAT` section, 40 bytes a copy), so memory grows with the number of copies and not with their triangles. An engine without the section gets the same copies as ordinary instances.

## v0.2.7 — 2026-12-13

### Command line

- **Batches, animations, passes and EXR from `repackshot-cli`.** `render` takes `--camera all --studio all` (and `--variant all`) to write every camera in every studio saved in the project, and `--animation [--frames A-B] [--fps N]` to write the timeline's frames, each file named by the project's name template as the render queue names it. The frames are the application's own for each instant (camera walks, moves, handheld, physics and effects). `--passes alpha,depth,normal,id,shadow,reflection,albedo,lightgroups` writes the pass files beside each image, as EXR or 16-bit PNG (`--pass-format`), and `-o image.exr` writes an OpenEXR. Animations are written as numbered images, not as a video (E8).

### Interface

- **3D mouse (Y11).** *Connect 3D mouse* (Settings ▸ Preferences ▸ Input, and the command palette) reads a SpaceMouse or another 3Dconnexion device through WebHID in Chrome and Edge and remembers it for the next start. With nothing held the puck orbits (tilt, roll, twist, about the selection when there is one), pans (slide) and dollies (push and pull); with the move tool and a selection it moves and turns the selected parts. Each motion is one undo step. Sensitivity for orbit, pan and zoom, the deadzone, the inversion of each axis and what the two buttons do (frame, the new *Reset view*, undo, redo) are in Settings. The desktop window cannot choose a device yet (WebView2 has no device chooser): it needs a reader in the launcher.
- **Sample furniture and textures, downloaded when you ask for them (K7).** *Add ▸ Sample furniture* lists eight free (CC0) Poly Haven models and the material's *Textures ▸ Sample textures…* eight ambientCG materials. Nothing is part of the app: each item downloads from its source, is checked against a fingerprint this version knows, and stays on your computer, so using it again needs no network. Every card shows the author, the source page and the licence, and they are credited in Settings ▸ About. ambientCG does not allow downloads from a page, so for textures you pick the zip you downloaded from its site. The engine's CI also renders the example room as a pinned regression.
- **The tertiary grey reaches 3:1 on every surface (H1).** `ink-3`, the grey of disabled controls, separators and handles, goes from `#9a9a9a` to `#7a7a7a` in the light theme (1.99:1 to 3.04:1 on the darkest panel) and from `#6b6b6b` to `#787878` in the dark one (2.69:1 to 3.25:1); still achromatic, and still below the secondary text. The contrast test now measures it, and a browser test checks that the render window and the material editor close with Escape from their own controls.
- **A menu keeps the keyboard inside from the moment it opens.** A Tab pressed right after a menu opened could leave it and move the focus behind it; the menu now takes Tab and Escape at once.

### Import

- **Live links from Blender and other programs (Y12).** An add-on for Blender (`tools/blender/repackshot_link`, in the desktop packages as `addons/blender/repackshot_link.zip`) sends a collection as glTF, on a button or on save, to the Repackshot running on the same computer, and the linked model is replaced through *Replace model*'s matching: the parts that are still there keep their materials, labels, variants and moves, in one undo step. The inspector's *Live link* section links a model the first time, and each linked model has *Auto-update* and *Update now*; the replace sheet opens only when the matcher is unsure (or every time, in Preferences ▸ Import defaults). The launcher takes the model on `POST /api/link/model` with its own key, read from a pairing file in the data folder; no web page can use it. Any other program can use the same endpoint, or a script that watches an exported file (`docs/LINKS.md`).
- **Replace model.** *File ▸ Replace model…* reads a new version of a model's file and keeps, part by part, the materials with their wear and labels, the names, visibility, locks, moves, physics roles, variants and animation clips. Parts are matched by path, then by name, then by shape and position; a sheet lists what was matched, what needs a second look and what has no counterpart, with a choice for each, before anything changes. It is one undo step, and what pointed at a part that is gone is removed and told (Y2).

### Animation

- **Motion blur, target lock and recorded walk-throughs (N5).** A camera has a *Motion blur* switch and a *Shutter angle* (180° by default when it is turned on; off for every project of before): what moves while the shutter is open blurs, the parts and the camera, in the engine and on the graphics card; the lights stay still, posed in the middle of the exposure. *Target lock* (*Lock onto the selection*, *Lock onto the target point*) keeps a part or a point centred as the animation moves it, over the camera's own movements and a walk's gaze. *Record camera* (Animation workspace) records what you do with the viewport's camera (orbit, pan, dolly) and makes a smoothed bar of it, one undo step. The scene file gets one optional section (`MOTN`) that an older engine skips; a project that does not move is the bytes it was.
- **Camera walk.** *Trace walk* (`W`, or the Animation workspace's *Trace walk* card): click on the floor for each point of a path, `Enter` makes the walk, `Backspace` takes the last point back, `Esc` cancels; the curve through the points is drawn as you go and every point is a handle you can drag. *Walk around* makes a closed walk once round the selection at the framing distance and the camera's height, looking at it, in one click. The camera walks the path at a constant speed (1.2 m/s by default) with a soft start and stop; in the animation's properties you set the eye height (standing, seated or free), the speed, where it looks (ahead, at a target, by the path's points) and *Simulate steps* (cadence, vertical and lateral sway, a slight nod, switched off as it stops). A first-use guide explains the tool (N3).

- **Camera moves library and handheld camera.** The Animation workspace's right panel has a *Camera moves* section with the moves of the library (turntable, push-in, pull-back reveal, arc rise, truck, pedestal, crane, spirals, whip pan…): pick one, set its length, distance, angle and ramp, and *Add at the playhead* puts it on the timeline as one undo step. *Handheld camera* adds a smooth, repeatable shake (the same seed always gives the same shake) as its own bar or over a camera clip, with subtle, medium and strong presets, an intensity, a frequency and a seed. A first-use guide explains the library (N4).

### Interiors

- **Furniture deliverables.** *File ▸ Export ▸ Furniture deliverables…*: the silhouette on white or alpha with its dimension layer (width, depth and height from the model's real bounds, in mm or inches, as an SVG and a PNG layer, composited or apart), a sheet of variants (each saved variant, or a material on chosen parts, labelled), the front, side, back and top elevations as orthographic renders named by the template with the variant, and a 2:1 panorama rendered in strips and stitched so no render holds the whole image.

- **A room, with its windows and doors.** *Add ▸ Room* builds a room (5 × 4 × 2.7 m, a window in the back wall) around what is in the scene, or on the floor of an empty one; *Cyclorama* is a floor that curves up into a white wall, and *Example room* brings a room with a sofa and a lamp. Its *Room* section sets the width, depth and height, the skirting, a finish for the floor, walls, ceiling and skirting, and lists its windows and doors, each with its wall, position, width, height and sill and whether it lets light in; handles on the selected room's openings in the viewport move and resize them (one drag, one undo step). *Hide the wall on the camera side* takes away the wall between the camera and the room for the camera only: it still lights the room and casts its shadows. The window glass is thin and does not refract. The windows show the environment (the sky or the HDRI) and let the sun and the sky in; *Exterior image* is an option that puts a picture, flat or far away with parallax, outside each window, and it blocks direct light until the interiors engine can see past it. The openings are saved with the room and written to the render as the places the light comes in by, for the interiors engine to use (K2).

### Materials

- **Metals with a physical edge.** The catalogue's twelve metals (anodised, brushed and polished aluminium, stainless and brushed steel, chrome, brass, copper, gold, titanium, cast iron and zinc) now take their colour and the tint of their edge from public measurements of each metal's optical constants (n and k), with the artist-friendly Fresnel of Gulbrandsen (2014): the base colour of a metal is what it reflects head on, and the new *Edge tint* is the colour it goes to where you see it at a grazing angle. **They look different on purpose**: copper, gold and aluminium are paler and closer to the real metal, chrome is darker, titanium is lighter, and the rims no longer go straight to white. Anodised aluminium, cast iron and zinc plating are coated metals: they keep their darker colour with the physical edge. Projects you already have keep the metal colours they saved. The graphics card draws them as the engine does; Fast shows the closest approximation it can (it has no edge tint to give). (M4)
- **Placing a texture by dragging.** Select a part whose material has an image map and press `T` (or *Place texture* in the texture section): drag on the part and the texture follows the pointer over the surface, `Shift` + drag (away from or towards the point) or the wheel scales it about the point under the pointer, `Ctrl` or `Alt` + drag turns it about that point the way your hand goes round it; on a touch screen one finger moves it and two pinch and twist. It works on any map and any projection (UV, planar, box, cylindrical, spherical); a chip names the map being placed and switches to the material's next one, and says when the material is shared by several parts, which all change. The offset, repeat and rotation in the inspector follow, a drag is one undo step, and `Esc` or `T` leave (Y8).
- **Brush: paint effects and materials on a part.** Select a part and press `B` (or the brush button of the viewport's toolbar): drag on the part to paint a layer over its material, an *effect* (wet, dust, snow, mud and earth, frost, scuffs, rust) that leaves the material underneath, or *another material* laid over it where you paint. The brush has radius, softness, strength, erase (also `E`, `X` or Ctrl), fill, mirror symmetry across X, Y or Z and pen pressure on size and strength; `[` and `]` change the radius. The paint is a mask at 1K, 2K or 4K in the part's second set of UVs, so it follows the part, crosses UV seams with no mark and is kept apart on two parts that share a material; each part has up to eight layers with an opacity and an eye. A stroke is one undo step. A part with no second set of UVs is offered *Make UVs for painting*. Masks are saved in the project, packed, and render the same in Fast, Full, the exports and the graphics card's programs, because a painted part is drawn as a node material with an image. A first-use guide explains it (E7c).
- **UV editor.** *UV editor…* (the UV button of the viewport's toolbar, or the command palette) shows the selected part's UVs, its own or the second set the brush paints in, as islands in the unit square: select, move, rotate and scale them, cut and stitch edges, pin vertices, *Relax* (as rigid as possible) and *Pack* them into the square with an even texel density, with a stretch heatmap and a checker, *Unwrap* in one click (smart by angle, or six box charts as the AR export) and export the layout as SVG or PNG. Every edit is one undo step, and you can paint the mask right on the layout. A first-use guide explains it (Y10).

### General

- **USDZ and glTF out, for AR.** *Menu ▸ Export ▸ USDZ (AR)…* and *glTF binary (.glb)…* (and the command palette) save the product's parts in metres at its real size, Y up, with their names, for iPhone, iPad and Vision Pro (USDZ) or any glTF viewer. A small sheet chooses the parts (all visible or the selection), the look (as it is or a variant), the texture size (512, 1024 or 2048) and the floor, and lists what the file leaves out. Plain materials go as colour, metal, roughness, glass, clear coat and emission; woods, fabrics, node materials, wear, images and labels are baked to maps (colour, roughness and metal, normal, emission) in the part's UVs, or in an automatic unwrap when it has none (Y4).
- **Material sheet.** *Menu ▸ Export ▸ Material sheet…* (also in the command palette and at the foot of your library) makes one picture with a ball of each material and its name, for catalogues and approvals. Choose the materials (the ones the visible parts use, all of the project's, or your library's), the shape (a sphere, a ball on a base or a rounded cube), the studio (the project's or a neutral catalogue one), the columns, ball size and gap, what is written under each ball, a title, the background (white, grey or black), Fast or Full quality and PNG or PDF. Every ball is rendered by the engine with the same studio and camera, so the sheet is comparable, with the material's wear and labels; it shows "Ball 3 of 24" while it works and can be stopped. The PDF is one page with the sheet and its names as searchable text, and the picture also goes into the results box (Y9).
- **Presentation mode.** *Menu ▸ Full screen presentation*, the command palette or `Shift P` shows the product alone, full screen, to show a client on a tablet or a laptop: drag, pinch or the wheel and the arrow keys turn and zoom it, a turntable spins it slowly, and small strips offer the project's variants, saved cameras and the studios saved with it. Nothing that edits is on screen, and what you choose there is only for the presentation: `Esc`, *Exit* or the back gesture leave it and the project is exactly as it was, nothing to undo, nothing unsaved (Y3).

### Rendering

- **Lens effects.** *Camera ▸ Lens ▸ Lens effects* adds four things a real lens and film do, each off until you turn it on: **ghost flare** (the double reflections between pairs of glass surfaces, drawn from the bright lights of the frame in the shape of the iris, their strength and colour from the lens's coatings: an uncoated lens shows them, a multi-layer one hardly), a **diffraction star** (the spikes of the iris's straight edges, as many as the blades or twice as many for an odd count, longer and stronger as the lens is stopped down), **bloom** (the far, faint tail of very bright lights across the frame, with the light kept) and **halation** (the film's reddish halo around highlights), and **dust and scratches** on the front element, seen against bright light and more at small apertures, always the same for the same seed so an animation does not flicker. They are made on the image, so the Full view, every render and every file format carry them; Fast does not draw them. Projects saved before render as they did (O6).
- **Veiling glare.** A traced lens now adds the haze that stray light makes inside a real lens: a wide, smooth veil that lifts the blacks and lowers the contrast, more with a bright window in the frame, with more glass surfaces and with poorer coatings. *Camera ▸ Lens ▸ Veiling glare* sets it (0 off, 1 the lens's own, up to 2) and says what share of the light it spreads; an uncoated double Gauss spreads 7.7 %, the same lens multi-layer coated 0.1 %. It is made on the linear image like the other image adjustments, so the Full view, the render and every file format carry it; Fast mode does not draw it. New traced lenses start at 1; a project saved before keeps the lens as it was (0). The simple lens has none (O3).
- **Fine control of a light.** Each light has a *Fine control* block in its inspector: how much of its light goes to the diffuse lobes (the matte body) and to the specular ones (highlights, the clear coat and what passes through glass), 0 to 100 %; which parts it lights and which cast its shadow (only these, or all but these, the studio floor included); a flicker for animations (amount, rate and seed, always the same for the same frame); and a *Solo* switch per light, here and in *Tune lights*, that shows only the soloed lights in the viewport (with or without the environment) and goes into a render only if you choose *Render with solo*. The graphics card draws it as the engine does. A project that uses none of it renders exactly as before (L8).
- **Library of environments.** *Environment ▸ Environments* lists 39 environments of our own and the eight preloaded panoramas, by kind (Studio, Outdoor, Indoor, Panoramas), with a search that reads the names in English and Spanish. The studio ones are lights painted on a sphere (softboxes, strips, discs, rings, umbrellas, a window with its bars, a cyclorama), each solved so that a card facing it gets the illuminance it was given in stops and the colour temperature of its lamp; the outdoor ones are skies (clear midday to sunset, golden hour, blue hour, overcast, partly cloudy, hazy, open shade, a moonlit night with seeded stars); the indoor ones are rooms baked by the application (a living room with an overcast or a sunny window, an office, a loft with pendants, a dusk room with lamps, a showroom, a workshop, a gallery with a skylight). Each has a thumbnail rendered by the engine on a chrome ball and a grey ball. Choosing one lights the scene with it in one undo step; nothing in the library is a third-party file (W2).
- **Save the environment as a file.** *Environment ▸ Save the environment as a file* writes the current environment, a recipe, a panorama of the library, an HDRI of your own, the studio dome, the sky or the flat colour, as a Radiance `.hdr` or an OpenEXR `.exr` (linear light, 32 bits) at 512, 1024, 2048 or 4096 wide. A recipe is built again at the size you choose; a file is resampled (W2).
- **False colour by exposure zones.** *Zones* in the view bar (or `X`) paints the Full view with the exposure zone of every pixel, eleven zones one stop apart with zone V at middle grey (18 %), and a legend that marks the crushed shadows and the clipped highlights. The zones are read from the linear light after the exposure and before the view transform and the image adjustments, so they say what the lights did, whichever view transform is chosen. It works on the processor, the graphics card and the live view of a render in progress (L9).
- **Light meter.** *Meter* (or `E`): click on the Full view to read a spot, drag to read an area. A small chip gives the EV from middle grey at the current exposure, the zone and the luminance; for an area, the average, the darkest and brightest points and the range in stops. It follows the image as it refines and changes nothing in the project (L9).
- **Bake the lights to an environment.** *Environment ▸ Bake the lights to an environment…* renders the current lights and set, without the product, from the product's centre as an equirectangular HDR panorama (1024, 2048 or 4096 wide, EXR or Radiance HDR). It runs in the render queue on the processor or the graphics card, saves the file, keeps it as the project's environment together with the setup it came from, and *Use it in place of the lights* switches the lights off in one undo step. An HDRI of your own is never replaced without asking (L9).
- **The clear field.** A light panel the camera sees (the bright field, backlit, silhouette and eclipse setups) is now drawn as a soft disc and no longer as a rectangle with sharp edges: the disc is inscribed in the panel, its rim is as wide as half the panel's apparent size, it narrows and dims as you look at the panel from the side, and the light it gives (what it lights, its reflections, its shadows) is the same as before. The graphics card draws it the same way. It matters when the camera is low or wide enough to see the panel (L1).
- **Line drawing.** The render window gains a fourth mode, *Line drawing*, for technical sheets and manuals: the edges of the model as seen by the camera, without ray tracing. It draws the borders of the CAD faces of a STEP or IGES part, the creases over an angle you set (30° at first), the open borders and the silhouettes. Lines behind something are found with a depth buffer and drawn faint, dashed or left out; visible and hidden lines have their own width, the silhouette can be a little heavier, and it is dark on paper or light on dark, with a transparent background if you want. It writes a PNG at the render size and an SVG with the lines grouped as visible, hidden and silhouette in the camera's frame, and the PNG goes into the results box like an image. The window shows a live preview at reduced size (Y6).
- **Caustics on the graphics card.** With *Render with ▸ GPU* (or *Automatic*) the card now renders the scenes with caustics on: the focus behind a glass ball or a cylinder, the light thrown by polished metal, coloured and dispersive glass, a liquid in its glass, a medium lit through a wall of glass and the caustics on the shadow catcher. The card traces a pass of photons for each sample, as the engine does, and its pictures match the CPU's. A scene that also has ambient particles, the weather's drops or a section view stays on the CPU, and the meter says why (G13).
- **Finish by Noise and the passes on the graphics card.** With *Render with ▸ GPU* (or *Automatic*), a render that finishes by noise, or that asks for passes or light groups, no longer goes to the CPU. *Finish by Noise* samples by blocks of 8 × 8 pixels as the engine does: the first round of 16 samples is for everyone, then the card gives each round to the noisiest blocks, and stops when every block is under the target or at the sample cap. The passes beside the image (alpha, albedo, normals, depth, part and material ids, circle of confusion, shadow, reflection) and the eight light groups of the mixer come from the card too, with the engine's rules: the exact ones from the ray through the centre of each pixel, the others summed over the image's own samples, the drops of the weather and the particles of the effects named as the engine names them. The card's pictures and passes match the CPU's. The first time a set of passes is used the card compiles its shader, which takes up to a minute: the render window and the viewport meter say so, and the card starts as soon as you turn a pass on (G14).

- **Render region.** *Render window ▸ Size ▸ Region* switches on a rectangle of the frame that the render traces alone: *Draw on the viewport* closes the window and waits for you to drag it out, then drag it to move it or its handles to resize it; it is saved with the project and a drag is one undo step. The engine renders only those pixels (on the CPU, the graphics card and the desktop engine alike), so a check of a detail takes a fraction of the time, and Finish by Noise and the passes follow it. The file is the region alone (the default) or the whole frame with the rest transparent, to paste over an earlier render. With *Refine only the region in the viewport* the Full view does the same. Animations and the 360° viewer render the whole frame, and the AI step does not run on a region (E5b-2).
- **Floor reflection in Fast.** A set's glossy or mirror floor now shows the product reflected in Fast mode too, blurred by the floor's roughness and faded by its reflectance, strongest at grazing angles, as the render's is. It costs nothing when the floor does not reflect, and is drawn at a lower resolution while the camera moves (E5b-2).

## v0.2.6 — 2026-12-12

### General

- **Automatic recovery.** *Settings ▸ General ▸ Automatic recovery* keeps a copy of the project every few minutes while there are unsaved changes — in the browser's storage on the web, in the data folder on the desktop. If Repackshot closes with unsaved changes, the next start asks whether to recover them; saving, answering *Don't save* or closing cleanly clears the copies (U8).
- **Access letters in menus.** *Settings ▸ Accessibility ▸ Underline access letters in menus* underlines one letter of each menu entry, unique per level, in English and in Spanish, and Alt + letter picks the entry; the application menu says its word and opens with Alt + M in both languages (U8).
- **Changing shortcuts.** In *Settings ▸ Keyboard shortcuts*, click a shortcut and press the combination you want. One that another action already has is offered to swap; each changed shortcut has its *Reset*, and *Reset all shortcuts* puts everything back. The keyboard, the tooltips and the command palette follow the changes (U8).

### Import

- **The CAD detail says what it costs.** The import sheet shows, under the STEP and IGES quality, about how many triangles, how much memory and how much time the chord and angle you have chosen mean, before the file is read again. It updates as you change the preset or the fields (Y7).

### Interface

- **A short guide the first time you open a feature.** The first time you open the Physics, Video or Animation workspace, the Queue, the render window, the node material editor, the lens editor, the Variants tab, Tune lights or Place by reflection, or the Ambient effects gallery, a short guide points at the real controls and says what they do and the usual flow, in three to six steps with *Next*, *Back* and *Skip* (also `←`, `→` and `Esc`). Each guide shows once, per feature and not per project; *Don't show guides again* turns them all off. *Help ▸ Feature guides* replays any guide, shows them all again, or turns them back on. A control that is not on screen (a folded panel, a small window) is skipped or shown in the middle, never an error. (First-use guides)

### Rendering

- **Ambient effects, rain, dust and snow, and the section view on the graphics card.** With *Render with ▸ GPU* (or *Automatic*) the card now renders the particles of the ambient effects (dust with its forward glow, snow, rain, drops of every shape, with the sides they are seen from and the minimum size on screen), the rain, dust and snow on the parts, in the air and on the studio floor, and the section view with its capped cut and the studio it leaves whole. The engine prepares the particles, the drops and the solids it caps and the card traces them; a scene it has not prepared stays on the CPU (G12).
- **A product page with all the variants.** In the render window's *360° viewer* mode, with *Variant ▸ All variants* and two variants or more, *One page for all the variants* writes one package in place of one viewer for each: a picker of the variants (swatches with their names) that swaps the turning views at the same angle and height, and a **Photo** button that opens the variant's still, rendered full size, in a dialog that closes with Escape, a click or the back gesture. The package keeps its layout (`index.html`, `frames/<variant>/`, `stills/<variant>.jpg`, `embed.txt`) and its single HTML file, and the player is still our own, with no library (Y1).
- **Panoramas, lenses, filters and the front glass on the graphics card.** With *Render with ▸ GPU* (or *Automatic*) the card now renders the equirectangular and fisheye panoramas, the thin lens with its iris, blades, profile, central obstruction, cat's eye, swirl, chromatic aberration, anamorphic squeeze, shift and tilt, the traced lenses (the catalogue's prescriptions with their coatings, the three colour bands through the glasses, the pupil's limits, the tilt and the artistic overrides), the effect filters (diffusions, glimmer, soft, net, star, streak) and the rain and dust on the camera's front glass. The lens is the engine's own, prepared once by the engine for the card, and the pictures match the CPU's. Around small bright lights the filters' halos are noisier on the card than on the CPU (G11).
- **IES lights, hundreds of lights and parts the camera does not see on the graphics card.** With *Render with ▸ GPU* (or *Automatic*) the card now renders lights that follow an IES profile, scenes with more than 63 lights and parts that emit, and parts hidden to the camera (a ceiling out of a plan view that still lights the room), with the engine's own reading of the profile and choice of lights (G10).
- **Translucent solids and liquids in their glass on the graphics card.** With *Render with ▸ GPU* (or *Automatic*) the card now renders wax, soap, milk, juice and translucent plastics (the light that walks inside the solid), and a liquid in its glass, a vessel with its drink, with the priorities of the nested solids. They match the CPU's picture (G9).

### Camera

- **Composition guides in the viewport.** The view bar gains a *Composition guides* menu: thirds, the golden ratio, the golden spiral (four turns, mirrored horizontally and vertically so its eye lands where the subject goes), diagonals, triangles, a centre cross and the safe areas (90 % and 80 %), several at once, drawn as thin grey lines over the frame the camera renders. They belong to the interface alone: no render, capture, thumbnail or export contains them, and the choice is remembered between sessions (Y5).

### Android

- **Updating from inside the app no longer needs several taps.** The download of the new version now goes on after a network blip: it retries with growing pauses and asks the server for the rest of the file instead of starting again, and what was downloaded stays for the next tap. A package already downloaded and checked is installed without downloading it again. Android's confirmation, which Android does not let an app in the background open, now waits for the app to come forward and can be shown again (*Show the confirmation*) if you left it with Back. The row says *Waiting for your confirmation in Android* while it waits (P5, P9).

## v0.2.5 — 2026-12-12

### Android

- **The native engine can be chosen in the Android app.** *Settings ▸ Render engine ▸ Engine ▸ Native* was greyed out outside the desktop application, even when the app's native engine was running. It is now available wherever a native engine answers. When the app's engine cannot be reached, the choice says why, and so does *Settings ▸ Render engine* under the engine's version (P11).

## v0.2.4 — 2026-12-11

### Desktop

- **Windows on ARM.** New packages for Windows on ARM computers (Snapdragon laptops and others), `windows-arm64-setup.exe` and `windows-arm64-portable.zip`. Repackshot runs on them natively instead of as an emulated x64 program, and renders with the processor's NEON instructions. A copy updates to its own processor's package. To move an x64 copy on an ARM computer to the ARM64 one, install it once.

## v0.2.3 — 2026-12-11

### Ambient effects

- **Rain falls as drops, not as sticks.** The *Rain* effect now draws raindrops: 1 to 2 mm across, slim, each with its round body and its tip, slanted by the wind. A rain added before keeps its look; to change it, choose *Shape ▸ Drop* in its *Advanced* section (S3).

### Android

- The Android app renders with the native engine, the same Rust engine as the desktop version, built for the tablet's processor (NEON on ARM), in place of the page's WebAssembly engine. Projects, library, saving and updates stay as they were. Where the engine cannot start, the app renders with the page's engine as before.

## v0.2.2 — 2026-12-04

### Rendering

- **Node materials and wear on the graphics card.** With *Render with ▸ GPU* (or *Automatic*) the card now renders the materials made of nodes and the wear of every material: the three tyres, the editor's examples, worn edges, dirt between parts, dust. The picture is the CPU's; on the card of the tests it comes out 7 to 17 times faster than with every core of the CPU. Editing a node shows at once: nothing is compiled (G7).
- **Wood and fabric on the graphics card.** The woods of the catalogue with their rings, pores and knots, bamboo, and the fabrics thread by thread (plain, twill, satin, canvas, knit, felt) are rendered by the card too, as materials, as Wood and Fabric nodes, and under a wear (G8).
- Still rendered by the CPU with *GPU* chosen, and the meter says why: translucent solids, liquids in their glass, caustics, the lens's optics, panoramas, ambient effects, rain and snow, the section view and IES lights.

## v0.2.1 — 2026-12-04

### Materials

- **Three tyres in the catalogue**, in *Other*: *Tyre, new*, deep black with the soft, leather-like sheen of fresh rubber; *Tyre, used*, matted by the road, with its mottled compound, a faint brownish bloom, scuffed edges and dust in the grooves; and *Tyre, old and cracked*, dry and greyed, with heavy bloom, water stains and a network of fine ozone cracks. They come as node materials, ready to edit in the node editor (M6).

## v0.2.0 — 2026-12-03

### Environment

- **Eight HDRIs ready to use.** *Environment ▸ HDRI file* now has a library of eight panoramas that come with the app: two studios of hard and soft light, a white studio with a window, a loft, a hall with tall windows, an empty room, a midday sky and a sunset. One click puts one on, as *Load HDRI…* does, and it is saved in the project. They are from Poly Haven, CC0: free for any use, commercial included. Each preview names its author.

### 360° viewer

- **A 360° viewer for a web page.** The render window has a third mode, *360° viewer*: the product from 24, 36, 72 or any number of views, at one or several heights, packed as a ZIP with a small page that turns it by dragging, touch, wheel or keys, zooms and goes full screen. When it is small enough it also comes as a single HTML file. The product turns under fixed lights, or the camera goes round it. The page asks nothing of any other address, tracks nobody, works with the keyboard and a screen reader, and speaks English or Spanish. After the export, the code to paste in the page is ready to copy (R2).

### Rendering

- **Render with the CPU or the GPU.** *Settings ▸ Render engine ▸ Render with*: *Automatic*, *CPU* or *GPU*. On a graphics card with WebGPU the Full viewport and the renders of the scenes it does come out many times faster, with the same light: lights, HDRI, sky, background images, parts that emit, image textures, labels, opacity and glass. Translucent solids (wax, milk, soap), node materials and wear, caustics and the lens's optics are not on the GPU yet: those scenes are rendered by the CPU, and with *GPU* chosen the meter says why. *Automatic* uses the card for every scene it does whole (G1, G2, G3, G4, G5, G6).
- **Shadow and reflection passes.** *Render ▸ Passes* has two more: *Shadow*, the shadow the product casts on the studio floor as a black layer with its own opacity, to lay under the cut-out over any page; and *Reflection*, the light the surfaces reflect apart from their diffuse light. In PNG 16-bit or EXR, in the queue and the batches like the others (K8).
- **Light mixer.** *Scene ▸ Light ▸ Light mixer…* renders the scene once and lets you mix the lights afterwards: an intensity and a colour for each, with the picture following at once. Apply the mix to the scene, keep it as a studio (day, evening, night) for the queue, or save it as an image or as one EXR per light (K8).

### Camera

- **Focus stacking.** *Camera ▸ Focus stacking*: the render takes several shots at different focus distances and merges them into one image, sharp from the front of the product to its back, or between two points you click, with the background as blurred as your lens has it. The number of shots is worked out from the aperture, the focal length and the size of the image, and the panel says how many and why; or set it by hand. Merge by depth (clean, no light halos) or by contrast (for glass and reflections), in every output format, and keep the separate shots if you want them (O5).
- **Not yet:** the viewport shows one shot, and animations, the command line and the AI of the desktop app do not use the stack. If you want everything sharp, the background too, a small aperture is one render and does it.

### Materials

- **Wear follows the scene.** Edges modelled round wear as sharp ones do, dirt gathers where one part stands on or next to another, and dust falls along the scene's vertical however a part is turned (E7b).
- **A new switch, *Wear ▸ Follow the scene*.** On for new materials. A wear drawn by v0.1.34 keeps the look it had until you switch it on (E7b).
- **Fast mode varies the wear per part**, as *Full* mode and the render do (E7b).
- **Material thumbnails show the wear** (not the worn edges nor the dirt: a sphere has no edges or crevices) (E7b).
- **In the node editor:** *Curvature* has *Edges and fillets* and *Cavities and contact*, and *Geometry* has *Facing up (scene)* (E7b).
- **Not yet:** *Fast* mode shows no worn edges, dirt or dust, and the studio floor gathers no dirt. (The notes of v0.1.34 said Fast showed the dust; it did not.)

### Video

- **Your own footage in the Video workspace.** *Import media…* (or a drop) brings in videos, still images and sound: MP4, WebM, PNG, JPEG, WAV, MP3, M4A, OGG and whatever else the system decodes. They are cut like the project's own results, with the same transitions (N7).
- **Sound.** Keep or mute the sound of a video; put music and voices on up to four sound tracks, with position, trim, volume, fades and mute, and their waveform on the track. Playing follows the sound (N7).
- **Exports with sound**: AAC in MP4 and Opus in WebM. If the system cannot encode one of them, the export says so and offers the other (N7).
- **The files travel inside the project**, up to 200 MB in all (they take a third more in the `.repack`). Larger ones are linked: the project asks for them when it is opened again (N7).
- **Smoother playing** of long videos in the monitor: they play instead of being sought frame by frame (N7).
- **Not yet:** a video played backwards has no sound, one at another speed changes pitch, and a file may have an hour of sound at most.

### Output

- **Output for: a whole output in one click.** The render window starts with templates: square on white, transparent cut-out, social, story and banner, and those of Amazon, eBay, Google Merchant Center, Etsy, Shopify, Walmart Canada, bol and Mercado Libre, with the numbers of their own public pages, the link and the day they were read. Each sets the size, the background, the format and the size limit, and frames the product by itself; your camera does not move. Choose several and they are rendered at once, with every camera, studio and variant you ask for (R1).
- **It tells you what an image does not meet**: product too small, background not pure white, under the size, file too big; before rendering what can be known, and in the result what was measured (R1).
- **Your own templates**, saved with the project, made from any other or from the window. `{output}` in the name tells the files apart (R1).
- **Colour profiles.** Every image Repackshot writes now says what colour space it is in: an ICC profile in PNG, JPEG and TIFF, the primaries in EXR. The pixels of an sRGB image are the ones of before (C3).
- **Colour space.** *Render… ▸ Colour space*: sRGB, Display P3, compatible with Adobe RGB (1998) and, for 16-bit PNG and TIFF, linear sRGB; in EXR and 32-bit TIFF, the primaries. For queue jobs, frame sequences and the AI image too. A wide space shows the same colours as the screen: it adds none outside sRGB (C3).
- **The command line**: `repackshot-cli render --colour-space display-p3` (default: the project's), and `colour_space` in the MCP tool (C3).
- **Not yet:** the profiles inside the textures and backgrounds you import are not read, there is no CMYK, videos are sRGB, and images made by running `rt` directly carry no profile.

### Image

- **The image adjustments in Fast mode, in the live view of a render and on the command line.** Glow, sharpen, saturation, contrast and vignette are drawn in *Fast* mode as you move them (not on a panorama), and renders made with `repackshot-cli` have them; `rt` takes them with `--finish` (E5b-2b).
- **Fixed:** in *Fast* mode a lens filter, a traced lens or a front glass no longer darkens a plain background.

### Product variants

- **Animations of each variant.** In *Animation* mode the *Variant* row works too: *All variants* renders one animation per variant (V1b).
- **Pictures in the Variants tab**: each variant shows how the product looked when it was saved (V1b).
- **The command line takes variants**: `repackshot-cli render bottle.repack -o out/ --variant all`; `info` and the MCP tools know them too (V1b).
- **AI post-processing on a variant**, in the desktop app (V1b).

## v0.1.34 — 2026-12-03

### Product variants

- **Variants.** A new *Variants* tab in the left panel keeps the looks of one product: the material of every part and what is hidden. Dress the product, press *Save this look as a variant*, change it, save another. A click on a variant shows it; each says what it would change (V1).
- **Render every variant at once.** The render window has a *Variant* row: the product as it is, one variant, or *All variants*. With the cameras and the studios it makes one batch (cameras × studios × variants), and `{variant}` in the name tells the files apart. The scene keeps the look it had (V1).
- **Not yet:** variants are for images (an animation renders the product as it is), have no thumbnails, and the command line has no option for them.

### Materials

- **Wear is drawn.** The *Wear* section of a material was saved and shown nowhere. Now *Full* mode and every render draw its eight types: worn edges, scratches, fingerprints and smudges, dust on what faces up, dirt in crevices, patina and rust, roughness variation and dents, each with its own amount under one master. *Used*, *Old* and the nine basics (*Showroom*, *Handled*, *Scratched*, *Dusty*, *Workshop*, *Weathered*, *Aged*…) are one click (E7).
- **Vary per part.** Parts that share a worn material do not repeat its pattern (E7).
- **Fast mode** shows an approximation a moment after a change: patina, scratches, smudges and dust, without the worn edges and the dirt in crevices (E7).
- **A new node, *Geometry*:** the surface's normal and how much it faces up, for your own graphs (E7).
- **Changed:** a material now comes out clean: its *Amount* starts at 0, with the wear its kind of material would have ready under it. Projects made before open as they looked: a wear nobody had changed (it was never visible) is set to *New*; one you had changed is kept, and is drawn now.
- **Not yet:** smooth, modelled fillets do not wear at the edge and the joint between two parts collects no dirt; dust settles along the part's own vertical; material thumbnails show the material clean.

### Image

- **Glow, sharpen, saturation, contrast and vignette now work.** The five sliders of *Scene ▸ Image* were saved with the project and applied by nothing. They are now drawn in *Full* mode as you move them, without starting the image over, and written into every render: PNG, JPEG, TIFF, EXR, DNG and the frames of an animation. In the viewport the vignette follows the camera's frame, so what you see inside the frame is the file (E5b-2a).
- **Changed:** a project or a saved studio in which one of those sliders had been moved looks different from now on, because the adjustment is applied. Set the slider back to 0 to have the picture of before.
- **Not yet:** *Fast* mode does not show them (the section says so), and renders made from the command line come out without them, with a warning.

### Physics

- **An effect's animation, from Physics.** After a simulation, the *Physics* workspace has a **Recording** row: play what was simulated, drag through it, and press **Render animation…** to render exactly that span as a video. It lands in the project's results, ready for the *Video* workspace (WS5).

## v0.1.33 — 2026-12-02

### Physics

- **A Physics workspace.** Its right panel is the physics of what you select, and nothing else; under the viewport, the physics bar, what can be done with the selection (*Drop*, *Drape over the part*, *Simulate as cloth*, *Convert to liquid*, *Convert to liquid source*) and a table of everything that takes part in the simulation: bodies, cloth, liquids and what stays still. A click on a row selects its part (WS4).
- **Behaves like.** Eight presets (rubber, plastic, wood, metal, glass, stone, foam, cardboard) set a part's density, friction and bounciness in one click; *From the material* gives them back (WS4).
- **Stop after.** How long a simulation of bodies and cloth runs before it stops by itself is now yours to set, from 1 to 120 s, and is saved with the project (WS4).
- **Everything falls, Nothing moves.** Two buttons for the whole scene: every part of the product becomes a body, or everything is still again (WS4).
- **Changed:** *Simulate physics* in a material's section no longer jumps to the Physics workspace, so the cloth's handles next to the switch stay at hand (WS4).

### Video

- **A Video workspace.** A new tab where what the project rendered is cut together: its videos and images go onto a track, in the order you want, and the monitor shows the result as you edit (WS3).
- **Basic editing.** Trim a clip by its edges, split it at the playhead (`S`), drag it to another place, duplicate it, change its speed or play it backwards; an image stays the seconds you say (WS3).
- **Transitions.** Cut, cross dissolve, dip to black or white, wipe, push and slide, with their duration and direction; a fade in at the start and a fade out at the end (WS3).
- **Titles.** Text over the clips, at the top, the centre or the bottom, in white or black, fading in and out (WS3).
- **Export.** *Export video* writes an MP4 (H.264) or a WebM (VP9), at the size and rate of the edit, and adds it to the project's results (WS3).

### Animation

- **The product animator.** The Animation workspace's right panel makes an animation in one click, at the playhead: select a part and **Open** (it swings about a hinge), **Slide**, **Unscrew**, **Spin**, **Fade out** or **Fade in**; **Turntable**, **Explode** and **Assemble** for the whole product; **Orbit**, **Push in**, **Rise** and **Pan** for the camera (WS2).
- **Hinges, slides and screws.** A hinge is placed on the part: its axis and one of nine places (an edge, the middle of a face, the centre), drawn in the viewport with the swing the part will make. It opens away from the rest of the product, and *Open the other way* turns it round. A screw also has how far it travels (WS2).
- **There and back.** Any animation can play to its end and return in one bar; a joint can also get *the way back* as a second bar (WS2).
- **The project's results.** What you render from a project is listed in the Animation workspace, and a finished video plays right there (WS2).

### Interface

- **Workspaces in the top bar.** *Render*, *Animation*, *Physics* and *Queue* are now tabs at the top, left of undo and redo, and each one has the window to itself: the timeline under the viewport, as tall as you drag it; the physics bar; the queue and the results history over the whole window. The bar under the viewport is gone (WS1).
- **Render… is at the far right of the top bar**, next to the last result (its thumbnail; a click opens it) (WS1).
- **The theme button left the top bar.** The theme is still in the application menu and in *Settings ▸ General* (WS1).

## v0.1.32 — 2026-12-02

### Physics

- **Cloth from the material.** A fabric, leather, rubber or paper material now has **Simulate physics** in its own section: switch it on and every part that wears the material becomes cloth, moving like that fabric (denim like denim, satin like silk). Next to it are how it moves: the fabric, its **weight**, its **stiffness** and how easily it **folds** (S9c).
- **Any part can be cloth.** Right-click a part ▸ **Simulate as cloth**: the part itself folds and drapes when the simulation starts, whatever it is made of (S9c).
- **More control over a cloth.** In the part's *Physics* section, next to *Stiffness*: **Folds** (the resistance to bending alone), **Damping** and **Friction**, with *Use the fabric's* to go back (S9c).
- **Fixed: the physics bar said "Nothing to simulate" with cloth in the scene.** It now says how many cloth parts *Start* will drape (S9c).
- **Liquid sources.** Right-click a part ▸ **Convert to liquid source** ▸ a liquid: the part stays where it is, as the tap, and the liquid pours from its tip when you press *Start*. Its *Liquid* section sets the **flow** (L/min), the **pressure** at the mouth (kPa), the **direction**, the **cone** and how long it runs, and says what those give: the speed the liquid leaves at and the width of the jet. Move the tap and the liquid follows. The run is recorded on the timeline like any other (S7b).
- **Faster water from a source.** A source's liquid is simulated in as many substeps as its speed needs, so a jet under pressure and water that has fallen a while keep their speed (up to about 4.6 m/s for 3 mm particles; the section says when a particle size cannot go as fast as the pressure asks) (S7b).

### Android tablets

- **The app updates itself.** *Settings ▸ Updates* and the notice at startup now work in the Android app: *Install and restart* downloads the new version, checks it and hands it to Android's installer, which asks to confirm. Before, the app could not reach the network, and each version was signed with a different key, so Android refused every update. From this version the releases are signed with one key. **Coming from 0.1.31 or earlier, uninstall Repackshot once and install this version by hand**; your files in *Downloads/Repackshot* stay (P9b).

### Desktop

- **Project files open with a double-click.** The Windows installer registers `.repack` for your user: a double-click opens the project in Repackshot, and the files show their own icon, a white sheet with the sphere. The Linux package and the portable's menu script do the same. With Repackshot already open, the project opens in a new window (P10).

## v0.1.31 — 2026-12-02

### Import

- **Missing files can be found or ignored.** A model chosen without the files it names (an OBJ's `.mtl`, the images of its materials) lists them in the import sheet under *Missing files*, with *Choose files…*, *Search a folder…* (desktop: the folder and its subfolders are searched by name) and *Ignore*. Whatever is found is read with the model, the sheet keeps its options, and a message says how many were found. With *Open the import sheet: Only when unsure*, such a model always shows the sheet.

## v0.1.30 — 2026-12-01

### Desktop

- **The application no longer closes after a file dialog.** On Windows, choosing a file to import or open (or cancelling the dialog) closed the whole application: the dialog's helper left behind a request to close the window. Fixed; and if the application ever closes by itself, its log now says why (B2).

### Automation

- **CLI and MCP in Settings.** A new section shows where this copy keeps `repackshot-cli` and `rt`, which Node.js it would run with, and the commands to copy with this computer's paths: a render of the project, the Claude Code command and the configuration of Claude Desktop and other MCP clients (P8b).

## v0.1.29 — 2026-12-01

### Import

- **Files of other programs say what to export.** A SolidWorks part or assembly (`.sldprt`, `.sldasm`) dropped or chosen no longer just says it is not a model file: it names SolidWorks and recommends saving it as STEP (AP214) or IGES, which bring every part, face and colour. Fusion, Inventor, CATIA, Solid Edge, Creo, NX, Parasolid, ACIS and JT files recommend the same; Blender, Nomad and KeyShot files recommend glTF, SketchUp, 3ds Max, Maya, Cinema 4D, ZBrush and Modo files FBX, and Houdini files USD (I4).
- **The faces of a Rhino model.** Each face of a surface or polysurface in a `.3dm` saved with its render meshes stays a face of its own, as in STEP and IGES: *Faces* selects it whole and *Separate parts ▸ By CAD face* makes a part of each (I4).
- **Vertex colours are reported.** A file with painted colour on its vertices (Nomad, ZBrush polypaint, scans) says so in the import sheet whatever its format (glTF, FBX, OBJ, DAE, USD, 3MF, 3DM, PLY); the colours are not used yet (I4).

### Linux

- **A Debian package** (`.deb`) for Debian, Ubuntu, Mint and the like: Repackshot in the applications menu and `repackshot` on the `PATH`, with no dependency. New versions come as a new `.deb`; the in-app updater leaves the package manager's copy alone (P7).

### Android tablets

- **Repackshot for Android tablets** (`.apk`, Android 10 or later): the whole application, its engine included, in a full-screen app that needs no network. Models and projects open with the system's file picker; renders, projects and exports are saved to *Downloads/Repackshot*. One finger turns the camera, two zoom and pan (P9).

### Automation

- **Renders without a window.** `repackshot-cli render project.repack -o image.png` renders a project with its own cameras, materials, studio and settings, or with the size, samples, time and camera you give (`--camera all`, several projects at once); `scene` writes the engine scene and `info` lists the cameras. It needs Node.js 22. `rt`, which renders an exported scene, now ships with the Linux packages and the Windows portable (P7, P8).
- **MCP server.** `repackshot-cli mcp` lets an assistant (Claude Desktop, Claude Code and other MCP clients) look into projects and render them; a render comes back to it as an image (P8).

## v0.1.28 — 2026-10-23

### Scene and ambient

- **Water that reads as water**: a drop running down a part leaves a continuous wet streak behind it instead of a dotted line of equal beads; only a drop running fast over a surface water wets well (paper, for example) sheds a few small pearls, at irregular distances (S3g).
- **Drops drawn their real size**: the outline of every drop is its contact with the surface in every state, so two drops that just merged and a drop hanging from an edge no longer look larger (or smaller) than they are; a hanging drop stays where its contact line is and stretches below it (S3g).

### Physics

- **Liquids**: right-click a part ▸ **Convert to liquid** ▸ *Water*, *Oil*, *Honey*, *Milk*, *Gel*, *Syrup*, *Orange juice* or *Red wine*: the part is hidden and a liquid part takes its shape, with the preset's look; *Start* in the physics bar fills it with particles and pours it into the parts that hold it and onto the floor, each liquid flowing as it should (honey slow and clinging, water quick to level). The run is recorded on the timeline like a fall, and each frame shows the liquid's surface in *Fast*, in *Full* and in the render. One undo step converts, another the run; *Reset* takes it away (S7).
- **The Liquid section** of the inspector changes the liquid and the particle size (automatic from the part's volume, or your own), and says how many particles to expect and, after a run, how many there are (S7).
- **A liquid inside its glass**: where a liquid touches the glass that holds it, the render bends the light at the ratio of the two (water in glass), not as two surfaces against air, so there is no bright line of air at the contact. A glass material has a *Nested priority* for overlapping clear solids (0, automatic: the glass holds the liquid). With an older render engine, the Liquid section says the contact is drawn as against air (S7).

### Updates

- **The update window's text follows the interface's text size.** The window that asks about a newer version at startup used fixed pixel sizes for its text, so it ignored the *Text size* setting; it now follows it like the rest of the interface.

## v0.1.27 — 2026-10-20

### Updates

- **The update window shows what changed, offers what Settings offers, and can skip a version.** The window that asks about a newer version at startup now carries the options of Settings ▸ Updates for that version — the main button (*Install and restart* or *Download*), *Release notes*, and the install followed in the window itself (progress with *Cancel the update*, *Restart now* when it waits, a failure with its reason and *Try again*) — plus a small *What changed*: the first lines of the release's own notes, in plain words. And *Skip this version*: the version is remembered and is not announced again, while a newer one still is. Settings keeps offering a skipped version — skipping silences the announcement, not the update.

### Accessibility and strings

- **Accessibility and i18n pass for v0.1.26 (H1).** The contrast, static-accessibility and string guards pass, and the strings added since v0.1.16 (sets and lights, the focus modes, the lens editor, the front glass) were reviewed in both languages with no correction needed. The 36 contrast pairs of the auxiliary greys still wait for a design decision on the tokens, and the in-browser audit could not be re-run in the environment at hand (its Chromium refuses the test's own local pages).

## v0.1.26 — 2026-10-20

### Updates

- **A newer version is asked in a window at startup.** The check at startup already found new versions, but only said so in a line of the status bar, easy to miss. Now a window asks whether to update, as the application opens: *Install and restart* on the desktop (or *Download* where the application cannot install), *Release notes* and *Later*. It is asked once per version and session; answering it leaves the offer as the status bar line, which stays until its own *Later*.

## v0.1.25 — 2026-10-20

### AI post-processing

- **Fixed: Test connection showed nothing.** The result line was written when the test finished and then wiped by the panel's own refresh, which runs as the test ends: with a key stored for the host, the refresh cleared the line, so the test seemed to say neither success nor failure. The result now stays until the endpoint's configuration changes or the key goes away.

### Projects and startup

- **Fixed: opening a `.repack` file closed the program.** The launcher rejected any argument it did not know, and the Windows build has no console, so running `repackshot.exe file.repack` — what a double-click does once the file type is associated with Repackshot — died silently, before the page ever loaded. The launcher now takes one project file (`.repack` or `.repack.json`) on its command line; the page asks the launcher for it at startup (`GET /api/startup-project`) and opens it, like a dropped file. A second file, or an unknown argument, is still refused.
- **Open project in the empty state**: the empty viewport now offers *Open project* next to *Import model* and *Load example part*, so a project can be opened without the menu or a drag.

## v0.1.24 — 2026-10-19

### AI post-processing

- **New API presets**: Google Gemini (`gemini-2.5-flash-image`, key in `x-goog-api-key`, image at `candidates.0.content.parts.1.inlineData.data`) and xAI Grok Imagine (`grok-imagine-image-2.0`, image at `data.0.b64_json`), written from the services' public API documentation and not yet tried against the live services.
- **Fixed: `{{image_base64}}` (and `{{depth_base64}}`, `{{edges_base64}}`) never filled.** The placeholder pattern allowed only letters and underscores, no digits, so a template using `{{image_base64}}` validated as *no image* and the render window's AI switch only ever opened Settings, never turned on. The pattern now takes digits too, on the page and in the launcher, and the shared cases cover it.
- **Test connection** (Settings ▸ AI ▸ Model by API): one minimal call through the endpoint as configured — a 512 × 512 solid grey tile, *Return this image unchanged.* — reporting whether the service answered with an image, or the call's error in words. On desktop it runs through the launcher (`POST /api/ai/ping`) with the stored key; on the web through the same code path as a render's call.

### Queue and render

- **Stopping a render saves the image so far**: pausing the queue, or *Stop* on the job being rendered, keeps the accumulation up to where the render had reached — saved apart as `<name>-partial` (a video's stopped frame as a PNG) and kept in the results history, marked *Partial*, with the samples it reached. The stopped job still starts over on *Resume*: a render is not resumed halfway, but the work it had done is no longer thrown away.
- **Fixed: the queue no longer starts from a `Ctrl/⌘ ⏎` pressed while typing.** The Render shortcuts were global, so they fired even inside a text field — typing a prompt and pressing the usual confirm gesture started a render without the Render button ever being pressed (only Pause was then available, as while a queue runs). Render and Render now are no longer global: they still work with the focus outside a field.

## v0.1.23 — 2026-10-19

### Camera and lens

- **Focus with a click takes what the image shows**: the point is the engine's own first hit in the whole scene along the clicked pixel's ray, the face the camera sees there, not the viewport's geometry along that ray; the engine's pick also steps over parts hidden to the camera, as the camera does (F1).
- Fixed: *Focus ▸ Object* focused on the centre of the object's box, which lies inside a solid product: wide open (f/1) the face the camera sees was out of focus. It now focuses on the surface the camera sees at the centre of the object's outline (F1).

### Scene and ambient

- **Moving parts get wet as they move**: a *Dynamic* part in a run with an effect on the parts now gets wet where its body takes it, step by step, with the rain it meets as it moves (more when it moves into the rain, none when it falls with it); its drops ride on it, weigh nothing while it falls freely and are thrown about when it lands. Before, a moving part was left out and stayed dry. Dust and snow still settle only on the parts that stay (S3e).
- **The studio floor gets wet**: with *Studio ▸ Floor* on, the floor under the effects' region gets wet, dusty and snowy, and the drips and splashes that fall on it leave wet spots; the render shows it on the shadow-catching floor (darker and with the water's reflection where wet, dust and snow where they cover it), and so does *Fast* (S3e).
- **Finer dust and snow edges on the set**: the large pieces of a set take finer samples where a shadow crosses them, so the edge of a dust or snow shadow on a backdrop or a floor card is no longer seen in steps (S3e).
- **Dust has grains**: where the dust on a part is thick, the render draws grains of the dust's size over its layer, and *Fast* the same grains (S3e).
- **The wind pushes the drops in the air**: drips and splashes falling through the air drift with the wind of the rain (S3e).
- **A drop runs down a sloping edge**: a drop that reaches the side edge of a tilted part runs along it, gathering what it meets, down to the lowest corner, where it hangs and drips; a level edge still holds it where it reached it (S3e).
- **Notices for an engine that would not draw them**: with an older render engine, the *On the parts* switch says so when the floor would show dry, and when the dust would show without its grains (S3e).
- **The physics of each part in one place**: a part's *Physics* section has two groups, *Motion* (the role, a line that says what it does, and only the fields that role uses) and *Weather*: whether the part gets wet, whether dust and snow settle on it (a part kept dry or clean still shelters what is below it) and its *Surface*, its material's or one chosen, with the size at which its drops start to run; a new *Water-repellent* surface beads water up and lets it run off early. Edits apply to every part of a group, a model or a multi-selection in one undo step. Under the material's name, a line says the part's physics and opens the section; an effect's *On the parts* now comes right after its *Shape*; and the physics bar says what *Start* will simulate, or that there is nothing to simulate and how to give it something (U16).

### Physics

- **Cloth**: a new role in *Physics*, *Cloth*: a part (its face picked at the *Faces* level, or the whole part; a closed solid keeps its volume with *Pressure*) folds and drapes over what is under it when the physics bar's *Start* runs, colliding with itself, the other parts, the falling bodies and the floor, and blown by the wind of the *Ambient* effects. Sharp edges and corners (the rim of a cap, the edges of a box) stay under the cloth instead of showing through it between its vertices (S9).
- **Fabrics by type and weight**: silk 60 g/m², fine cotton 120, poplin 150, linen 200, wool 300, denim 400, canvas 600, felt 800, thin leather 900, thick leather 1,200 and neoprene 1,500, each with its stretch along its threads, its shear between them and its bending rigidity, the bending measured on the simulated versions of the textile laboratory's cantilever and drape tests: woven fabrics drape in soft rounded folds, the heavier ones in fewer and broader folds, instead of creasing like paper; *Weight*, *Stiffness* (on the stretch, the shear and the bending alike) and *Thickness* on top; anchors along the top edge or inside a box; self-collision and *Keep area* (S9).
- **Drape over the part**: in the context menu, the inspector and the palette, a sheet of cloth falls over the selection and drapes it, in one undo step (S9).
- **Cloth is recorded** into the animation like every simulation, and the viewport in *Fast* and the render in *Full* draw the frame the playhead shows; the physics bar says how many vertices the simulator moves. With an engine built before this version the rest of the simulation runs without the cloth, and the bar says so (S9).

### Engine

- **Cloth in `rt_phys::cloth`**: extended position based dynamics with an orthotropic membrane per triangle (stretch along the warp and the weft and shear between them, after Strain Based Dynamics), dihedral bending calibrated so that a cantilever measures the fabric's rigidity, area and pressure constraints; collisions with the cloth itself (a spatial hash grid), the rigid bodies, the floor and the static triangles, and of the cloth's surface with the sharp vertices and edges of the parts and of the bodies' hulls (point against triangle and edge against edge); the wind with gusts; the `CLT1` format (version 2) and the `cloth_*` exports of `rt.wasm`. Deterministic: the same bits natively and in WebAssembly, on both SIMD paths and with any number of threads (S9).
- The cloth's frames reach the render as the part's own mesh, so no new scene section or capability bit is needed (S9).

## v0.1.22 — 2026-10-18

### Scene and ambient

- **Drips and splashes fall through the air**: the drop that drips off a part and those a splash throws fly with gravity and the air (at most at their terminal velocity) and settle afterwards, where they land, instead of at once; while they fall they show in *Fast*, in *Full* and in the render, and the physics bar says how many are in the air (S3d).
- **The meter says what is on the parts**: *Rain*, *Dust*, *Snow* or whatever there is together, on how many parts and, with rain, the drops on them and in the air (*Rain and dust on 4 parts: 1,443 drops, 12 in the air*), or *Nothing on the parts yet*; before, it said *Rain on the parts* even with only dust or snow (S3d).
- **Notice for an engine that would not draw the drops in the air**: with an older render engine (with bit 8 and without bit 9), a drops effect says so below *On the parts* (S3d).
- **Organic drops on the parts**: drops grow as rain lands on them and they merge, stay put until they pass the critical size of their face's tilt and material, then run down, taking the drops in their way, growing and speeding up; two drops that touch show a neck for a moment and their centre moves smoothly to where their water is; a large drop on a steep face leaves a rivulet of small beads behind it (S3f).
- **Drops take shapes**: a running drop is stretched along its path with a rounder head and a thinner tail, a drop held on a slope bulges downhill, two that merge show a neck, and a hanging one stretches downward and pinches off, in *Fast*, in *Full* and in the render (S3f).
- **Hanging and dripping one drop at a time**: a drop that reaches an open edge stops and hangs there instead of running off; under an edge or a face that looks down, it grows, necks and lets go of a single drop, about 60 % of its water, and what stays grows again (S3f).
- **Notice for an engine that would draw the drops round**: with an older render engine (with bit 8 and without bit 10), a drops effect says so below *On the parts* (S3f).

### AI post-processing

- **Every control does what its sentence says, step by step**: Light, Bounces, Wear and micro-detail and Style strength are now a gain on what the model did in their band (none at 0, as the model made it at 50, twice at 100), where before they could only let through half of it at their defaults; the default Intervention asks the model for an img2img strength of 0.3 (0.2 before; 0.6 at 100) (X6).
- **The style is a real colour grade**: each of the six styles, *Natural* included, is a grade the guard applies itself, the same with any model; before, a style was only words for the model and the six gave the same pixels (X6).
- **The preview is a stored example**: the reference scene rendered by the Full engine and passed through the guard with the test model at every step of every control, which changes as a slider moves without calling any model, says what it is and at which values it was made; *Preview my scene (Full engine)* runs the AI on the job's own scene, always drawn by the Full engine (X6).
- **What the guard did, in plain words**: where its caps held Light, Bounces, Wear or the style's overall change back, how much of a material's colour change it kept, and which checks made it lower the strength; and under each control, what it acts on (X6).
- Fixed: an AI model that changed nothing brightened the image by a hair (the guard's median of the overall change was half a histogram bin off); the focus check rejected the Wear a material in focus rightly took next to an out-of-focus floor (X6).
- **The model through an API**, if you choose it: *Settings ▸ AI post-processing ▸ Model by API ▸ Run the model ▸ Through an API*, per installation. The render window's AI line says which is active (*Through an API · … · host*) (X7).
- **A generic HTTP image-to-image endpoint**: URL, method, the key's header, more headers, a JSON or multipart template with placeholders for the image, the prompt, the negative prompt, the strength and the seed, and where the image is in the answer; the problems are listed until it can be used (X7).
- **Two presets** written from the services' public API documentation and not yet tried against the live services: Stability AI Stable Diffusion 3.5 image-to-image and OpenAI image edits (X7).
- **The API key stays on this computer**: in the desktop application's data folder (the launcher calls the API itself and the page never reads the key back) or in this browser's local storage, with a warning; shown masked, sent only to the host it was saved for, and never in a project, the library, the settings, a log or a message (X7).
- **Consent before the first send**: turning the AI on with a host never allowed asks in place, *Allow and send* · *Not now*; remembered per host and revocable in *Allowed hosts*. Nothing is sent before, not even the preview (X7).
- **The guard on every API result**, with the same protections and report as a local model; a rejected result keeps the engine image unchanged (X7).
- **Failures worded and bounded**: a refused key, a rate limit, a time-out, a network or server failure, an answer that is not a PNG or is far too large, and a redirect each have their message in English and Spanish; only time-outs, rate limits, network and server failures try again, at most *Tries of a call* times (2), waiting what the service asks up to 30 s (X7).
- **The size sent**: each tile at the service's longest side or fixed sizes, and its answer brought back to the tile's size (X7).

### Engine

- **Drops through the air in `rt_phys::wet_parts`**: the drip and the drops of a splash fly (gravity and a drag with Atlas, Srivastava and Sekhon's terminal velocity) and settle on the first face they meet from the front, in a later step; each frame lists them (S3d).
- **The `WETF` section**: the scene's drops in the air, which the engine draws as water spheres next to the caps; bit 9 of the capabilities (`FEATURE_WET_FLIGHT`, `/api/info` says 1023) (S3d).
- **The drops with their part's id in the part and material passes**: a cap, that of the part it is on; a drop in the air, that of the part it came from (before, that of the caps' instance) (S3d).
- New pinned hashes: the parity scene with the drops in the air (`PINNED_S3D_FLIGHT_4SPP`, `rt --write-s3d-flight-example`) and its six passes (`PINNED_S3D_PASS_*`), the same in scalar, SSE2, AVX2, with 1, 4 and 16 threads, in `wasm32-wasip1` and in the real `rt.wasm`. `PINNED_WET_PARTS` and `PINNED_S3C_WET_4SPP` move, on purpose: the parts simulation is no longer S3c's; with S3c's scene, the engine gives its earlier image (S3d).
- **Organic drops in `rt_phys::wet_parts`**: the merge looks along the path each drop swept, keeps the volume and relaxes the survivor to the centre of volume over a few capillary times; a sliding drop has Cox and Voinov's dynamic contact angles and leaves the beads of a rivulet once its rear angle falls far enough; drops held at open edges and under faces that look down neck and let go of 60 % of their water (Harkins and Brown); every frame carries the shapes of its changed drops (S3f).
- **The shape tail of `WETP`**: one `DropShape` per drop after the drops (`SHP1`), which the engine meshes as deformed caps (16 × 8, the normals of their faces); bit 10 of the capabilities (`FEATURE_WET_SHAPES`, `/api/info` says 2047); an older engine ignores it and draws round caps (S3f).
- New pinned hashes: the organic parts (`PINNED_S3F_PARTS`) and their scene with the drops' shapes (`PINNED_S3F_ORGANIC_4SPP`, `rt --write-s3f-organic-example`), the same in scalar, SSE2, AVX2, with 1, 4 and 16 threads, in `wasm32-wasip1` and in the real `rt.wasm`. `PINNED_WET_PARTS`, `PINNED_S3C_WET_4SPP`, `PINNED_S3D_FLIGHT_4SPP` and the six `PINNED_S3D_PASS_*` move, on purpose: the parts simulation is no longer S3d's; with S3d's scenes, the engine gives their earlier images (S3f).
- **`rt-post`**: the band gains (`BAND_GAIN_AT_100`), the styles' grades (`style.rs`), `MAX_STRENGTH` 0.6, the job's style (`RPJ2`; `RPJ1` still reads, as *Natural*), the report's `capped` and each material's `kept`, and a deterministic **test model** (`test_model.rs`) that `post.wasm` exports (`post_test_model`) and `rt-fake-sd` serves as its `model` image. `tests/fixtures/ai-guard.json` moves on purpose with the guard's new law (X6).
- **`rt --ai-inputs <prefix>`** writes the linear image (`RPL1`) and the passes (`RPP1`) of a render, what the AI post-processing starts from (X6).
- **`ModelBackend`** in `rt-app`: the desktop pipeline's model call goes through one interface, the local runtime as before and a remote API through the system's `curl` (key through standard input, no redirects); `/api/ai/apikeys` and `aiRemote: 1` in `/api/info` (X7).

### Tools

- `tools/s3d-check.mjs`: the note for an engine without bit 9 (in English and in Spanish; with dust, none), the drops in the air with the physics bar and the new meter with its capture, the meter with only dust, and the achromatic chrome; the sheet `out/rain-dust-sheet.html` carries the drops in the air of each photo of the parts and says how many there are (S3d).
- `tools/s3f-strip.mjs`: the strip `docs/ui/rain-organic.png`, the S3f scene rendered by the native engine at six instants, aimed at the drop that slides; `rt --write-s3f-strip` writes its frames (S3f).
- `tools/ai-preview-sheet.mjs` makes the stored example (`public/ai-preview/`, 161 WebP images, 0.74 MB) and a contact sheet; `tools/ai-x6-check.mjs` checks the section in the browser and makes its captures; `tools/ai-post-check.mjs` follows the new preview (X6).

### Project

- **All documentation is in English**, written for the public: the roadmap, the specification, the architecture, the interface guide, the changelog, the gallery and the release notes of every version. The manual Windows test plan moves out of the release notes into `docs/testing/windows-checklist.md`. The interface stays bilingual.
- **`.github/workflows/release-notes.yml`**: replaces the notes of releases already published with their current `docs/release-notes/<tag>.md`, every release or one tag.
- Fixed: the release workflow's smoke test failed with `fetch failed` when building `rt-cli` took longer than the launcher keeps an idle connection; the example scene is now built before the launcher starts.

## v0.1.21 — 2026-10-18

### Scene and ambient

- **The *Shape* leaves *Advanced***: it is one of the always-visible controls of an effect, right after the *Size*, with the *Mix* weights below it (S3b).
- **Rain, dust and snow fall on the parts** (*On the parts*, in the controls of *Rain*, *Water drops*, *Dust motes*, *Pollen*, *Dust cloud*, *Ash* and *Snow*): *Start* on the physics bar simulates them on the parts that do not move. Drops settle and splash, merge, stay anchored until their critical size according to the part's material, slide over the surface from face to face, hang and drip off the edges onto what lies below, and leave the surfaces wet (glossier, and darker on porous ones); dust settles where the part is flat enough and sliding rain carries it away; snow piles up where it is supported. What is sheltered stays dry. The set's parts get wet as a film. The recording is a *Physics* clip of the scene that is saved with the project; *Fast*, *Full* and the render show the playhead's frame, and the bar says how many drops and drips there are (S3c).
- **Notice for an engine that would draw the parts dry**: with an older render engine (without bit 8), the effect says so below *On the parts* (S3c).

### Camera and lens

- **The front glass in *Fast***: an approximation made with the drops and motes the engine places, the drops as soft discs with a dark edge and the dust as a tint or a few motes, as defocused as the aperture leaves them; the meter says it is an approximation and of how many drops and motes (S3b).
- **The front glass fed by the scene** (*Drops and dust ▸ From the scene*): *Start* on the physics bar simulates the rain and dust of the *Ambient* effects falling on the glass. Drops settle where the rain crosses it (a camera looking down does not get wet with vertical rain; with wind towards it, it does), merge, stay anchored until their critical size and slide according to the camera's up, and their trail carries the dust away; dust stays where the glass faces upward. The simulation is recorded in a *Physics* clip of the camera that is saved with the project; the inspector says which effects feed it, what is at the playhead and whether the scene has changed since it was recorded (S3b).
- **Notice for an engine that would draw the scene's glass clean**: with an older render engine (without bit 7, such as an earlier desktop launcher), *Camera ▸ Lens ▸ Filters ▸ Front glass* says that the render will show the scene-fed glass clean (S3c).

### Engine

- **`rt_phys::wet`**, rain and dust on the front glass, fixed-step and deterministic: arrivals by each effect's flux through the glass face, drops that merge by volume, anchored by the hysteresis of their contact line (Furmidge) and that slide with their trail, dust with an angle of repose that the trail cleans; the WET1 format and `wet_*` in `rt.wasm` (S3b).
- **The glass drop by drop**: the end of `GLAS` carries the drops and motes of a simulated glass, and the engine takes them as they are; capabilities bit 7 (`FEATURE_GLASS_LAYOUT`, `/api/info` says 255). `rt_scene_glass_len` / `_copy` give the page the glass as the engine places it (S3b).
- New pinned hashes: the parity glass after 5 s of rain (`PINNED_WET_PANE`) and the example through it (`PINNED_S3B_WET_4SPP`, `rt --write-s3b-wet-example`; the WET1, `--write-s3b-wet-spec`), the same in scalar, SSE2, AVX2, with 1, 4 and 16 threads, in `wasm32-wasip1` and in the real `rt.wasm`. No previously pinned hash moves (S3b).
- **`rt_phys::wet_parts`**, rain, dust and snow on the parts' meshes, fixed-step and deterministic: samples per triangle, arrivals by each effect's flux with what stands in between, splashes (Mundo, Sommerfeld and Tropea), Furmidge with tangential gravity, sliding from triangle to triangle with their trail, hanging and dripping, parts as a film, dust and snow with their angle of repose; the WPT1 format and `wpt_*` in `rt.wasm` (S3c).
- **The `WETP` section**: the water, dust and snow of each sample of an instance and its drops; the engine puts dust, a film of water (and darker porous surfaces) and snow on top of the material, and draws the drops as water caps. Capabilities bit 8 (`FEATURE_WET_PARTS`, `/api/info` says 511) (S3c).
- New pinned hashes: the parity parts after 5 s of rain, dust and snow (`PINNED_WET_PARTS`) and their render (`PINNED_S3C_WET_4SPP`, `rt --write-s3c-wet-example`; the WPT1, `--write-s3c-parts-spec`), the same in scalar, SSE2, AVX2, with 1, 4 and 16 threads, in `wasm32-wasip1` and in the real `rt.wasm`. No previously pinned hash moves (S3c).

### Tools

- `tools/s3b-check.mjs`: the *Shape* among the visible controls, the glass in *Fast* and the rain on the glass with the physics bar, with its three captures; `tools/rain-dust-sheet.mjs`, the `out/rain-dust-sheet.html` sheet (rain at 0, 2, 5 and 15 s and dust at 0, 30 and 120 s on the glass, with the drawing of the glass beside it) (S3b).
- `tools/s3c-check.mjs`: the notices of an engine without bit 7 or without bit 8 (with an `rt.wasm` of patched capabilities, `tools/wasm-features.mjs`), rain on the parts with the physics bar and its capture, and the achromatic chrome; the `out/rain-dust-sheet.html` sheet adds the bottle on the *Perfume* product-type set under rain at 0, 2, 5 and 15 s, dust at 0, 30 and 120 s and snow at 0, 10 and 30 s (S3c).

## v0.1.20 — 2026-10-18

### Materials

- **The wood of the *Wood* family shows its rings, pores and knots in *Fast***, like the same wood with the *Wood* node: the preview bakes it through the graph that *Simple → Nodes* gives, the same path, and the same pixels come out. Before, in *Fast*, it had only its average colour and its knots; in *Full* and in renders nothing changes (M3d).
- **The knots of a wood in *Fast* fall where *Full* puts them**: baked wood (that of the family and that of the *Wood* node) no longer carries the knots in its bake, placed in the parts' box, but on top, on each part and with its mesh's test, like the engine. On the knotty pine ball, the three visible knots fall within a tenth of a pixel of those in *Full*; the family and the node still give the same pixels (M3e).
- **The fabric of the *Fabric* family is woven in *Fast* when its threads are visible**: if a thread takes up at least 2.5 texels of the bake on its parts (on a 120 mm part, canvas, mesh, carbon and knit), the preview bakes it through the *Fabric* node and puts its fuzz on top; a finer fabric stays with its average colour, without moiré, as before (M3e).
- **A material fade on a knotty wood shows in *Fast***: the copy of each part with its knots did not become transparent with the fade (M3e).

### Scene and ambient

- **Drop shape** in *Ambient ▸ Advanced ▸ Shape*: a round body and a tip that follows it, against the velocity (a falling drop points upward), with its *Drop length* and its *Tip*. In *Full* and in renders the water of a drop refracts like that of rain, without caustics (S3).
- **Mix of shapes**: *Shape ▸ Mix* distributes an effect's particles among points, flakes, streaks and drops according to a weight per shape, and says the share each gives; each particle keeps its shape for good. And *Shape variation*: some drops and streaks longer or shorter than others (S3).
- New preset, **Water drops**: transparent drops that fall with their drop shape and different lengths (S3).
- The shape is now a list (*Point · Flake · Streak · Drop · Mix*): the five buttons did not fit in the inspector (S3).
- *Fast* draws drops as drops and each particle of a mix with its shape, the one the engine gives (S3).

### Camera and lens

- **Front glass** in *Camera ▸ Lens ▸ Filters*: a sheet in front of the lens with water drops and dust on it, like a lens in the rain or a wet window. Controls: *Drops* (the share of the glass they cover), *Drop size*, *Dust*, *Seed* and *Distance* (automatic, where the front element is, or up to 200 mm). The engine traces it as real geometry: each drop refracts like the lens it is (a soft disc with the scene upside down inside and the dark edge), those that touch merge into one with their volume, and the dust is dark, soft motes. Without drops or dust, the image does not change by a bit. It shows in *Full* and in renders; *Fast* does not draw it and says so (S3).

### Engine

- The **drop** as a particle primitive (the convex hull of two spheres, with its cone solved from the point of the ray closest to it) and the **mix of shapes** per particle, with the new fields of `FXAM` (228 B, written only when there is any: earlier effects keep their 200 B). `rt_particles_shapes` gives *Fast* the shape of each particle (S3).
- The **front glass** (`GLAS`, `rt_core::optics::glass`): drops as spherical caps that merge by volume and refract camera rays with their Fresnel and total internal reflection, and dust motes; the drops are on the glass, not in the frame (S3).
- Engine capabilities bit 6 (`FEATURE_DROPS`): an engine without it receives a drop as a sphere, a mix as its heaviest shape and no front glass (S3).
- Two new parity scenes with their hashes (`rt --write-s3-drops-example` and `--write-s3-glass-example`), the same in scalar, SSE2, AVX2, with 1, 4 and 16 threads and in the real `rt.wasm`. No previously pinned hash moves (S3).

### Tools

- `tools/s3-check.mjs`: the drop and the mix in *Fast* and the front glass in *Full* in Chromium, with its three captures; `tools/wasm-parity.mjs --expect-shapes` (S3).

## v0.1.19 — 2026-10-17

### Queue and project

- **A job's studio travels with the project.** A queue job with a saved studio (one, or *All studios* of a batch) saves in the project a copy of that studio, just one per studio even if many jobs use it, and renders in it. A project opened on another machine or in another browser profile, without those studios in the library, renders its batches just the same; before, they failed with *The studio “…” is not saved any more*. If the library has a studio with the same id but saved over, jobs that were already there keep their copy and a new one takes the studio as it is now (N2b).
- The HDRI, background image and textures of those studios go in the project **once per image**: a studio with the project's HDRI only adds a few kB of JSON (N2b).
- In the queue, a studio that came with the project and is not in your library has a line with **Add to my library** (N2b).
- Earlier projects open the same; a job from a project older than N2b looks for its studio in the library, as before, and if it is not there it fails with the reason. When edited with the studio in the library, it takes its copy (N2b).

### Camera and lens

- **Focal-length switch, *Keep the size of what is in focus***, next to the focal length in the camera inspector and in the palette. Off (the default, as in a camera), when the focal length changes the camera stays and the framing changes; on, the camera moves closer or farther along its axis so that the plane in focus (the distance, point or object of F1) keeps its size in the image: the perspective changes, not the size. A line below says which is active, and that with a locked, orthographic or panoramic camera there is nothing to move. Each arrow step, each drag and each typed value is an undo entry; the interior lenses follow it too. It is saved with each camera, in the project and in the library's studios; earlier ones open it off (C2).
- **Lens editor** (*Camera ▸ Lens ▸ Edit elements…*): the elements of a traced lens, on a copy (the catalogue's never changes): the radii, thickness, glass (those of the catalogue's lenses) and diameter of each one, smaller or larger, the air to the next, **adding** an element in front of or behind the chosen one, **deleting** one and **turning it 180°**. Each edit is an undo entry. After each one the engine checks the lens and gives the design focal length, flange distance, f-number, image circle, distortion and light towards the corner, with the cross-section kept up to date; a lens that forms no image, lets no light through or has a negative gap says why and is not applied, but you can keep editing. *Apply to the camera* sets it as the camera's own lens and *Save to library…* saves it in *Mine*; it goes back and forth with the project and with the library file (O2c).

### Materials

- **The *Wood* and *Fabric* nodes** in the material editor: the procedural wood of the *Wood* family (rings, figure, pores, fibres and knots) and the fabric of the *Fabric* family (weave, threads per cm, relief, twist), with the same parameters in the same units; they give colour, roughness, anisotropy, the normal of their relief and its height (the fabric, also its fuzz). Switching a wood or a fabric to *Nodes* gives its node connected to the output, and going back to *Simple* returns it as it was; the graph paints the same as the material in *Full* and in renders, and in *Fast* the rings are now visible (a cut through the front of the part) (M3c).
- The wood graph example becomes the catalogue's oak with the *Wood* node (*Oak (Wood node)*): it looks like the *Wood* family. Before it was two noises and a ramp with rings around the part's axis (M3c).

### Engine

- The information of a traced lens now also gives the **design focal length** (`designEflMm`: that of the prescription as written, before scaling it to the camera's), which the lens editor shows. Nothing of render: no pinned hash changes (O2c).
- **Pattern nodes in material programs**: eight new instructions (`WOOD`, `WOODR`, `WOODH`, `WOODN` and the four `CLOTH*`) run E6's wood and fabric with the same code as their family, placed on each part like the material (the mesh's box frame, the instance's scale and the knots with their surface test); the roughness is stretched along its grain or across the thread. E6's pattern scene painted with *Wood* nodes gives the same hash as the family's (`0x5ed1bf32`); the fabric one with *Fabric* nodes, a new one. Engine capabilities bit 5 (`FEATURE_PATTERN_NODES`); `rt --write-m3c-wood-example` and `--write-m3c-cloth-example`. No earlier pinned hash moves (M3c).

### Tools

- `tools/batch-check.mjs` also checks N2b in Chromium: a batch over two studios saved in one profile and opened in another with an empty library renders in its studios, and the queue offers *Add to my library* (N2b).
- `tools/lens-editor-check.mjs`: the lens editor in the built application with the real `rt.wasm` (open, add, turn, apply) and its two captures (O2c).

## v0.1.18 — 2026-10-17

### Camera and lens

- The **thin lens** is now called the **simple lens** (*Simple lens*), in the interface, the help and the documentation; projects still save it the same way and open unchanged (O4).
- **Bokeh and advanced optics belong to the simple lens**: with a traced lens they do not appear, and choosing a bokeh no longer takes the camera out of its traced lens by any path (if one arrives, a notice says it is an option of the simple lens). Going back to the simple lens finds the bokeh and advanced optics as they were. The three bokeh types of the traced lens (coma comet, focus breathing, variable spherical aberration) leave the grid, which keeps the simple lens's 17: they belong to its lenses in *Lens ▸ Traced lens* (O4).
- The traced lens has **More options** (formerly *Advanced*) with its own **tilt and shift**: the engine turns the real lens relative to the sensor until its plane of focus is the one the simple lens would have with the same tilt, and says how much it turns it; the rest of the diaphragm (roundness, rotation, obstruction) is also there. The anamorphic adapter does not tilt, and says so (O4).
- **Easier tilt**, on both lenses: the amount on a slider and the direction towards which the plane recedes on a dial with four shortcuts (*like the floor, like the ceiling, like a wall*); **Through two points…**: two clicks on the product set the tilt and the focus distance so that both come out sharp, in a single undo step; and the **plane of focus drawn in the viewport** while it is adjusted or always (*Show the plane*) (O4).

### Camera

- **Click-to-focus lands on the exact pixel** of the exact view: the click takes the primary ray the engine traces through that pixel (with the playhead's pose, the camera looked through with its own frame, the distortion of a traced lens) and what it hits, on both faces; the distance that makes it sharp is the engine's (the depth; with tilt, the hinge plane that passes through the point; with a traced lens, where the fine detail has the most contrast, which wide open lands millimetres from the paraxial plane). Measured on a tilted checkerboard with 135 mm at f/1.4: the sharp band passes through the click (F1).
- **Three focus modes per camera**: *Distance* (as before), *Point* (a point on a part that the focus follows when orbiting, approaching, moving the part, on the timeline, in the queue and in batches) and *Object* (a part, a group or the model, by its centre). In the camera inspector, with the distance as a logarithmic slider next to its value (in *Point* or *Object*, moving it switches to *Distance* from the distance it was following, in a single undo entry); in a part's menu, *Keep in focus*; in the palette, four commands. The viewport marks the selected camera's point. If the point's part or the object are deleted, the camera returns to its last distance and says so. Earlier projects and cameras open by distance (F1).
- With the interior cameras: the click also focuses with the orthographic, the 360° panorama and the fisheye (without depth of field: the distance is the point's), and with *Straight verticals*, where the level camera that is rendered counts (F1).
- *Through two points* (O4) leaves the camera focused by distance, in the same undo entry, and with a traced lens it focuses with its real rays: the average of what the engine solves for the two points (F1).
- Fixed: the *Full* viewport of a camera looked through used the active camera's frame (a 9:16 one focused up to 35 mm off in the corner); a traced lens in the *Full* viewport was traced for the viewport's sensor and was not the render's; the focus chosen with a click did not follow the camera when orbiting or approaching; and the click did not see the back face of a single-sided surface that the engine does render (F1).

### Engine

- `rt.wasm` exports `rt_scene_pick` (the primary ray of an image point and what it hits) and `rt_scene_focus_at` (the distance that focuses a point); `LENS` accepts `frame_sensor_mm` at the end. No pinned render hash changes; the peaks of the O1 and O2 scenes are pinned and checked in `rt.wasm` in CI (F1).
- **Tilted traced lens** (Scheimpflug through the real surfaces): the angle is solved with the lens's paraxial optics so that the plane is the simple lens's, the centre is refocused with real rays and the pupil limits are traced on a 9 × 9 grid of sensor positions. Without tilt, not a bit changes: all pinned hashes hold; a new one for the O4 scene. `rt --write-o4-example` and the `rt --tilt-sheet` sheet (O4).
- The tangent-space **Normal map** node no longer lets a normal point into the surface: a blue below 0.5 is reflected to the outer hemisphere, the same in the engine and in *Fast* (C1).
- The AI post-processing guard tolerates double by default: mean ΔE₀₀ 4 and 95th percentile 6 per material, and 4 px of edges, the same numbers as *Settings*. It measures an edge moved up to two pixels beyond the limit (before it did not see more than about 3 px) (C1).
- The **Normal map** node in part space also lets no normal point inward: with an intensity above 0.5 and a map against the surface, it reflects it in its plane (C1).
- Two pinned hashes move, and only because of the flakes of the M3b example's card (a noise in a normal map): `PINNED_M3B_PROGRAMS_4SPP` and the fifth of `PINNED_M3B_PROGRAM_VALUES` (C1).

### Interface

- **The viewport always starts in *Fast*.** Before, it started in the last mode, and on a fresh install that was *Full*: the engine started rendering as soon as the application opened, without a model. The *Viewport mode at start-up* setting disappears; *Full* is chosen in the top bar. `tests/start-mode-browser.test.ts` guards it, and it fails with the previous start-up.
- The default AI **intervention** goes from 30 to 50, and the guard's factory tolerances in *Settings ▸ AI post-processing ▸ Advanced* are doubled (4, 6 and 4 px). Saved settings that still had the earlier factory values take the new ones; a chosen one stays (C1).
- The guard tolerances in *Settings* **really apply**: each post-processing, in the queue and in the preview, takes them to the launcher or to the web guard (C1).
- The **Interior** scene type starts with the *Midday window* light recipe when the lights are those of the untouched product type; going back to the previous type leaves the lights as they were (C1).
- Choosing a set or a setup over the untouched product-type lights replaces them without asking; with own or edited lights, the *Replace · Hide · Add* question stays as it was (C1).
- Doctor: clipping with *Standard* is a warning (a plain white background looks for it) and the fix proposes **AgX** instead of *Filmic* (C1).
- The *Metallic paint with flakes* graph example tilts the normal with the noise's red and green and leaves the blue at 1: all the flakes face outward (C1).

### Accessibility

- Secondary text (`ink-2`) reaches 4.5:1 (WCAG AA) on all its surfaces: in the light theme it goes from `#6b6b6b` to `#5f5f5f`. Main text stays at 7:1 (C1).
- The *coming soon* label, the *Smoothing* range and the names of hidden rows and switched-off lights go from the muted grey (`ink-3`) to the secondary one, at 4.5:1 (C1).

### Tools

- `tools/o4-check.mjs`: both lenses in the built application (sections of each, the plane through two points as one undo entry, the plane in the viewport, the traced lens's tilt with the engine's angle, the return to the simple lens) and their captures; `tools/lens-check.mjs` and `tools/optics-check.mjs` follow O4 (O4).

### Documentation

- The SPEC says in a single place that the size of textures and procedurals is in millimetres, absolute, with *Fit to the part* as an option (C1).

## v0.1.17 — 2026-10-17

### Engine

- Two new camera projections: **equirectangular panorama** (360° × 180° in a 2:1 image) and equidistant **fisheye** (up to 360°, black outside the image circle), at the end of `CAMR`; a file without them keeps its bytes (K3).
- **Visible to camera** per instance (bit 2 of `INST.flags`, `INSTANCE_NO_CAMERA`): the camera does not see the part, while shadows, bounces and reflections still do; it is the plan with the ceiling that keeps giving light (K3).
- **Exterior multiplier** on the camera ray: it darkens what the camera sees of the environment, also through the windows, without darkening the light that comes in (K3).
- `rt_features` and `/api/info` say the engine reads the interior cameras (bit 4, `FEATURE_CAMERAS`); three new pinned images (plan, panorama and fisheye), equal on every SIMD path, with 1, 4 and 16 threads, in WASI and in `rt.wasm`; none of the earlier ones moved (K3).
- A new pass, **alpha** (the seventh, bit 6 of `RNDR.passes`): the coverage of the objects, from 0 to 1, with edges smoothed like the image (each camera sample counts if its ray finds a surface). The studio floor, the environment, the background and the light panels the camera sees are worth 0 (N2).
- `rt_render_tile_alpha` in `rt.wasm` and in the pool; the launcher's `RPP1` file carries it last, and the pool and the launcher give the same plane (N2).
- The pinned hashes of X2's six passes and of the images do not move; alpha has its own (`PINNED_PASS_ALPHA`, `PINNED_E5_PASS_ALPHA`), equal in scalar, SSE2 and AVX2, in WASI, in the real `rt.wasm` (`tools/wasm-parity.mjs --expect-alpha`, two new CI blocks) and through the launcher's API (N2).
- With a transparent background and only opaque objects, the alpha pass is the film's alpha bit for bit, also with edge samples (N2).

### Interface

- The **Light** section groups the catalogue into **Sets** (what builds background, floor, cards or pool of light with their lights: the 16 sets and the product type's rig) and **Lights** (what only places lights: the usual setups and the *Interior* recipes). Each group has its filters, which combine: *Product type* and *Subject* in *Sets*, *Style* (with *Mine*) in *Lights*, with the count of what they leave and a short notice if they leave nothing. No key changes (L7).
- With lights in the scene, choosing a set or a setup asks what happens to them: **Replace**, **Hide** (they stay switched off and the *Lights* list switches them on again) or **Add**, with *Remember my choice*; it is changed in *Settings ▸ Preferences ▸ Lights*. An undo entry that states the answer (L7).
- All the thumbnails of the light catalogue have the same size (that of the setups, like *Dark field*), and a button to the right of the section header makes them small, medium or large; it is remembered (L7).
- **Straight verticals** in the *Camera* section: the camera is rendered level and the lens is shifted to keep the framing, with the shift note; the *Interior* type switches them on (K3).
- **Eye height** with the presets *Standing* 1.5 m and *Seated* 1.1 m, and **interior lenses** 24, 28 and 35 mm (K3).
- **Projection**: *Perspective*, *Orthographic*, *Panorama 360° (2:1)* and *Fisheye*; the *Elevation* and *Plan* views; Fast mode draws panoramas from the six faces of a cube with the same map as the engine (K3).
- **Visible to camera** in the *Part* section, in Fast and in Full (K3).
- **Automatic exposure** in the *Image* section, with the *Brightness (EV)* control, the measurement in a note and in the status bar, the *Bright day · EV 7* and *Evening lamps · EV 5* presets and the *Exterior (camera ray)* slider; the *Interior* type switches it on (K3).
- *Settings ▸ Preferences ▸ Default render for new projects*: the *Downloads* and *Choose folder…* buttons of *Folder when finished* are no longer cut off. The icon was on its own line and the text fell below it, outside the button's 26 px; now icon and text go on the same line in any segmented control with an icon. `tests/seg-clip-browser.test.ts` guards it, in the browser and in both languages.
- *About*: the credits stay with the public literature the engine follows and the third-party licences.
- **Step arrows on every value**: each numeric field carries two stacked arrows **▲ ▼** on its right. A click steps up or down (with `Shift`, a tenth; with `Ctrl`, ten), and held down they repeat after a pause; a press, however long, is a single undo entry. The arrow that reaches the minimum or maximum switches off, and a disabled field switches off both. They are not tab stops: the field keeps its usual keyboard, drag and typing. In the X, Y, Z triplets and in a slider's field the pair is finer, and the value keeps the room it had (U15).
- **Sliders where they fit**: a value with a natural range (a factor from 0 to 1, a percentage, an angle in a fixed range) becomes a slider with its field and its arrows beside it: *Friction* and *Bounce*; the bokeh's *Rotation*, *Tilt* and *Tilt axis*; the *Angle* of a filter and of a circular pattern; the *Smoothing angle*; the *Rotation* of a texture and of a label; on an own light *Azimuth*, *Elevation*, *Rotation*, *Spread*, *Cone angle*, *Transition* and *Sun disc*; in the render window the JPEG *Quality*, the denoise *Noise* and *Strength*; in Settings *Orbit speed*, *Zoom speed*, *Gizmo size* and *Default intervention*. Distances, sizes, powers, counts and times remain fields (U15).
- The render window's **Time** field (`hh:mm:ss`) is now a numeric field like the others: it can be dragged, has its arrows (one minute per step) and is typed as a time, `mm:ss` or seconds (U15).
- The simple-lens controls that switch off with a traced lens (*Profile intensity*, *Cat's eye*, *Tilt*, *Tilt axis*) can no longer be dragged while they are off (U15).
- **Passes** in the render window, where it said *coming soon*: *Alpha*, *Depth*, *Normals* and *Part ID*, each a file next to the image (`<name>_alpha`, `_depth`, `_normal`, `_partId`), in 32-bit float **EXR** or **16-bit PNG**; the part ID carries a `.json` legend of who is who (N2).
- **Studio** in the render window: the scene as it is, a saved studio or **all**; with *All cameras*, a **cameras × studios batch** (2 × 2 gives four images, camera by camera), with the template `{project}_{camera}_{studio}`. The studio is put on a copy of the project: the open project is not touched and the camera keeps its view (N2).
- The window says the size of the batch (*Batch of 4 images: cameras 2 × studios 2*) and warns when the template would give two files the same name (N2).
- **ZIP**: a switch packs the files of whatever a *Render* or *+ Add to the queue* command put in the queue into a single ZIP (own writer, uncompressed, no dependencies), which downloads when the last job of the group finishes; if the ZIP could not be created, the files are saved one by one (N2).
- The queue shows each job's studio next to its camera and *+3 passes · ZIP* at the end of the name; *Stop* on the second of three jobs leaves it *Cancelled* and the queue goes on with the third (N2).
- `{studio}` in the name is the job's saved studio; without it, the name of the product type as before. A studio that is no longer saved makes its job fail with the reason and the queue goes on (N2).

### Tools

- `tools/batch-check.mjs`: in Chromium with the real `rt.wasm`, a 2 × 2 batch with alpha, depth and part ID in a 20-file ZIP that `unzip` and an own reader accept, the passes read by the specification, the 16-bit PNGs, and cancelling the second of three jobs; captures `docs/ui/batch-window.png` and `docs/ui/batch-queue.png` (N2).
- `tools/light-catalogue-check.mjs` checks in the browser the two groups, their filters, the question and the sizes, and makes L7's captures; `tools/sets-check.mjs` and `tools/scene-type-check.mjs` follow the new section (L7).
- `tools/number-fields-check.mjs`: the arrows on all the fields of the start screen, a click and a held press on *Focal length* (one step, one undo entry each), the angles of an own light and the *Preferences* speeds as sliders; captures `docs/ui/u15-light-fields.png`, `u15-part-triplets.png` and `u15-settings-sliders.png` (U15).
- `tools/doctor-engine-check.mjs` types the render time into the new numeric field (U15).
- `tools/k3-check.mjs`: the interior camera in the browser on a test room (straight verticals, plan with the ceiling hidden, panorama, achromatic chrome), with three new captures (K3).
- `tools/render-window-check.mjs` no longer times out at its step (g): it closed the results viewer with a fixed pause, and an Esc that arrived before the viewer opened deselected the body; *Copper* then asked for *Replace all* inside the palette, which was still open and swallowed Ctrl+Shift+Enter. Now it waits for the viewer before closing it, checks the selection and that the palette closes, and if something fails it says so within seconds; U5's four captures were re-recorded with today's interface, `render-window-animation.png` with video now available.

### Known limitations of this version

- There is no WASD walkthrough with a fixed height: it is left for the walkthrough phase (N3) (K3).
- The panorama is rendered whole, not in strips: strips belong to the deliverables (K6) (K3).
- In Fast, nothing is drawn on top of a panorama (outline, gizmo, glyphs) and the panorama carries no gradient background or background image: they show as colour (K3).
- Automatic exposure is measured by the page: a scene exported and rendered with `rt` outside the application carries only the compensation (K3).
- The image curve is the view transform; *Low contrast*, the long roller, ISO and shutter are still not done (K3).
- The *Interior* type does not move the camera to eye height; the presets are in the *Camera* section (K3).
- The alpha pass is an **object mask**: it is not the alpha of a render with a transparent background when the path goes through glass (which does count as a surface) or the floor is a shadow catcher with its shadow; a texture's cutouts count as a surface. With *Finish by noise* it carries the samples of the first round (N2).
- Passes are for images: an animation does not write them. Of the engine's six passes only four are offered (not albedo, material ID or circle of confusion) (N2).
- A job with a batch studio does not go through AI post-processing, and job plugins save their images separately, outside the ZIP (N2).
- The library's studios live in the browser: a project opened on another machine with jobs that use a studio that does not exist there fails them with the reason (N2).
- The ZIP is assembled in memory and written when the last job finishes: closing the page before then loses it, and a very large batch with EXR passes may not fit (no ZIP64, 4 GiB at most) (N2).
- Native command-line batches (`rt` reading projects, E8) are still not done (N2).

## v0.1.16 — 2026-10-17

### Accessibility

- The command palette keeps focus while it is open (Tab does not leave its field), closes with Escape from anywhere and returns focus to the control that opened it (H1).
- Menus and inline confirmations cycle with Tab without letting focus out, and when they close they return focus to the button that opened them; a window opened from the main menu (*Settings*) returns it to the menu button (H1).
- *Reduce motion* also switches off the smooth scrolling of the render window's plugin strip (H1).
- A browser test checks in 20 interface states, in Spanish and English, that every button without text has its name from `strings.ts`, the Tab order and the focus of palette, menus and confirmations (H1).
- A test measures the contrast of every grey text on its surfaces in the four themes. 36 pairs fall below 7:1 (auxiliary greys) and are pending a visual decision; no colour changes (H1).
- In the animation drawer, presets are announced as buttons again (inside a list), the tree of what is animated tells assistive technology which row is active and **↑ ↓** go to the animation above or below; the ruler, which is for the pointer, no longer has a label without a role (N1).

### Interface

- English: *Center* becomes *Centre*, like the rest of the strings in British spelling; the Spanish strings were reviewed (accents, tone) with no further changes (H1).
- **Encoded video**: in the render window in *Animation* mode, *Video* stops being *coming soon* and writes **a single file** WebM (VP9, or VP8 where VP9 is not available) or MP4 (H.264), encoded in the page with the browser's WebCodecs (also on the desktop, which is Chromium) and written by own muxers. Only what this system encodes is offered, asked at start-up; what it does not shows disabled saying why, and the frame sequence is always there. A video has an even size (N1).
- The Doctor's **Output format** check now reads what the system encodes: it warns only of a video with a codec that is not encoded here (a project made on another machine), with *Fix* to frames; a video that is encoded is no longer a warning (N1).
- New animation types: **Fade** (the opacity of a part, a group, the model or a material goes down to a percentage; reversed, it appears), **Pan** (the camera turns on itself), **Material colour** (the colour of a material, and of all the parts that carry it, changes to another) and **Sun arc** (the sun travels its arc of the day around the celestial pole, 15° per hour). *Tour* stays reserved in the catalogue (N1).
- A **spin** or a **flip** of a part or group can turn around a **pivot**: the centre of another part (a lid on its hinge) or a point (N1).
- **Custom curve** with **two handles** that are dragged (one undo entry per drag), moved with the arrows or typed (N1).
- **Camera change** on the camera track: a click on a shot opens its properties (camera, duration, and *Cut*, *Fade to black* or *Fade to white* with its duration; the cross-fade, *coming soon*). The fade is drawn over the cut, shows in the viewport on playback and comes out in every rendered frame (N1).
- The **wizard** of *+ Animate…* goes in **three steps** with *Back* and *Next*: the target (also *A material*), a **grid of cards** of types grouped into *Parts*, *Camera*, *Light and environment* and *Materials*, and the numbers (N1).
- Animations appear **under their target in the scene tree** (those of a part or a group, and those of the model under the model); a click opens the timeline with it chosen (N1).
- A project from the first interface opens in the timeline with its shots as segments of the camera track and its moves as bars, and plays back the same as it did (N1).

### Tools

- `tools/video-check.mjs`: Chromium's codecs, a 2 s video at 12 fps with the application's writer and the real encoder (VP9 and VP8), the three-step wizard, a fade to black, the curve with a handle dragged and undone, the whole path of a WebM render read by ffprobe; captures `docs/ui/animation-n1-wizard.png`, `animation-n1-cards.png`, `animation-n1-curve.png` and `render-window-video.png` (N1).

### Known limitations of this version

- Open-source Chromium (the one used for tests) does not encode H.264: there MP4 shows disabled; Chrome, Edge and the desktop's WebView2 usually do encode it. Video quality is automatic (about 0.1 bits per pixel) and the video carries no alpha or sound.
- A video is saved whole at the end: if the job stops, nothing is left (a frame sequence is written image by image). Job plugins do not yet go through the frames of a video, and the history keeps its first frame.
- The cross-fade between cameras and the rendered preview are still *coming soon*; so are a spin's free axis and the *Tour*.
- In *Fast*, a node material does not change colour with *Material colour* (it does fade in the engine); a fading part is seen as a translucent copy that writes no depth.
- The sun arc uses a fixed pole (behind the product, at 45°): the latitude and where north is are pending a decision.
- There are no changes in the Rust engine (`engine/`).

## v0.1.15 — 2026-10-17

### Interface

- **Scene type** in the *Product* section of the inspector, above the product type: *Product · Interior · Catalogue*. Changing it rewrites the starting values and removes no control: **Interior** sets sun and sky, 16 bounces, no caustics, no contact shadow of its own, AgX transform, 512 samples that finish by noise with denoise and 28 mm; **Catalogue**, the studio dome with a white background, soft contact shadow, 8 bounces, no caustics, Standard transform, 256 samples and 50 mm. It is a single undo entry; changing type and going back leaves the project as it was except for what was touched in between; a loaded HDRI and a locked camera are not touched. It is saved in the project, and earlier projects open as *Product* (K1).
- **Interior** style in the light-setup catalogue (the last of the ten), with seven recipes: *Morning window*, *Midday window*, *Afternoon window*, *Overcast*, *Night lamps*, *Blue hour* and *White studio room*. Each one chooses its world (sun and sky, or the studio dome) and brings its exposure and the environment's intensity: the time of day is the brightness of the image. They carry no decoration, and the 88 earlier setups do not change. Their figures are a proposal pending a decision (K1).
- **Interior Doctor**: with the *Interior* type, seven more checks in the Doctor, each with its *Fix*: *Scale and units* (a file in metres read as millimetres), *Opening for sun and sky*, *Window glass* (thick or refractive: it makes it thin), *Lens too wide* (under 18 mm), *Eye height*, *Near clipping* against the wall and *Wall normals*. In *Interior* the Doctor's scale check no longer compares with the product type's size (K1).
- Choosing a recipe (or any set without decoration) no longer switches on the floor and contact shadow, and stops leaving the previous set's background in the frame or overwriting the background that had been set (K1).
- **Engine Doctor**: the Doctor gains the checks that read the engine, in the same popover and with the same form as the scene ones (each with its sentence, its fix and *Fix all*). **Engine**: `rt.wasm` loaded and with its workers, with the reason if not (it is not compiled, it predates the page, it did not start, the system gives no workers) and a warning if the pool is of one only. **SIMD**: warns that the scalar build is running and why (the system has no simd128, *SIMD* is on *Off*, `rt-simd.wasm` is missing, the desktop engine has no vector path). **Denoise**: in the viewport but not in the render, at strength 0, or an engine without a denoiser; off everywhere is a decision and does not warn. **Tone**: with *Standard*, the clipped highlights of what the engine has accumulated. **Fireflies**: isolated very bright samples in the *Full* viewport's accumulation. **Output format**: video (a codec that is not encoded here, or a single file that a failure loses). **Time budget**: the time does not reach the samples, with the speed the engine measured (D1).
- What the project can change has a *Fix* (one undo entry, *Doctor: Denoise*) and goes into *Fix all*; what it cannot (`rt.wasm` missing, a single worker, no simd128) is a warning that says why and *Not fixable here*, with no false fix; if a *Settings* row limits it (*Threads*, *SIMD*), the **Settings** button opens it highlighted and the Doctor does not change the application's settings (D1).
- The checks that cannot be stated now show switched off with their reason (*The engine is still loading*, *Needs the viewport in Full…*, *Measuring…*, *Not measured yet…*) instead of the generic *Not available yet: needs the engine* (D1).
- The Doctor runs again when what the engine ones read changes (image, engine, budget and render animation output settings, or the viewport image) and also after **undo** and **redo**, which before left the findings the state was saved with (D1).
- The texts of *Engine*, *Denoise*, *Tone*, *Fireflies* and *Output format* in the Doctor's catalogue, which spoke of Cycles, now speak of Repackshot's engine; their keys remain. Two new keys come in, `simd` and `budget` (D1).
- `status().scan` in both engines (the pool and the launcher): what the Doctor reads of the accumulation (pixels that are fireflies, the framing by stops), read again when the samples double; the workers say in their first message whether their `rt.wasm` exports the denoiser (D1).

### Fixes

- An action that a store listener sent while it was being notified of an undo, a redo, a reset or the closing of a transaction waited for the next `dispatch`, which could take a long time; now it is applied when the notification ends (D1).

### Tools

- `tools/scene-type-check.mjs`: checks in the browser the control, that the inspector has the same controls with each type, the seven recipes with their thumbnails, the seven Doctor rows and the round trip; it leaves `docs/ui/scene-type-interior.png` (K1).
- `tools/doctor-engine-check.mjs`: the Doctor with the real engine in Chromium (*SIMD* on *Off*, denoise only in the viewport, a 5 s budget, *Fix all* and an undo) and the capture `docs/ui/doctor-engine.png` (D1).

### Known limitations of this version

- The *Interior* type sets 28 mm without moving the camera: the part looks smaller until the interior camera arrives (eye height, straight verticals, automatic exposure; K3). The *Catalogue* cyclorama and the room are not there yet either (K2).
- The interior checks read the room from what is there: the closed space is the parts' box with the camera inside, the opening is a glass or a transparent material. The *Opening* fix sets the *White studio room* recipe, whose lights stay around the part and not inside an imported closed room; the good fix belongs to K2.
- *Wall normals* looks at closed surfaces and flat walls with the camera inside; it does not see a wall without thickness, and only looks at the first 500,000 triangles of the scene per pass.
- *Long roller* and *Low contrast* from the *Interior* table are not applied: the tone mapping does not have the parameter and *Contrast* is not yet applied by the engine. The displayed units are an application preference and do not change with the type.
- The day recipes use whatever sky haze there is (that of *Environment*), and *Overcast* is the studio dome with a diffuse window, not a clouded sky.
- The thresholds of *Tone*, *Fireflies* and *Time budget* are a proposal, pending a decision (ROADMAP D1, “What did not fit the plan”).
- With the launcher's engine and its viewport denoise on, the sums that reach the page are the filtered image: fireflies show as “nothing to count” (the framing by stops is still read).
- Two fireflies next to each other see each other as a bright neighbour and do not count; in *Fast* there is no accumulation to read.
- Reading the accumulation runs on the main thread every time the samples double (from 16 on): about 40 ms in a 1280 × 720 viewport, 160 ms at 2560 × 1440 and 330 ms at 4K.
- The video check does not yet fire with this version's settings: encoded video arrives with N1 and until then the output is a frame sequence.
- There are no changes in the Rust engine (`engine/`): no pinned hash has moved.

## v0.1.14 — 2026-10-17

### Engine

- **Section view**: a plane that removes one side of the part and caps the cut with the colour of its material (closed solids only; an open mesh shows its interior). What is removed is neither seen nor shades, in the camera, reflections, refractions, shadows and photons; a cut glass refracts through its cap. The same image with any number of threads, equal in the browser, in the launcher and in `rt` (`rt --write-q1-example`). Without a plane, the same pixels as before. The background, floor and cards of a set are not cut (Q1).
- New `SECT` section of the scene format (20 B) and bit 1 of `INST.flags` (the studio is not cut); `rt_features` and `/api/info` publish the section bit (Q1).
- **IES lights**: an own reader of the IES LM-63 text format (type C photometry, `TILT=NONE`; type B or A and `TILT=INCLUDE` are rejected with their message, and so are truncated files, counts that do not match, angles that do not grow and negative candelas) and an IES-type light: a point or a small sphere whose intensity in each direction is the file's, bilinearly interpolated between its angles with the file's symmetries, oriented by the light's axis and rotation and scaled by its power (the profile gives the shape and the power the level: as bright in its brightest direction as a point of that power). It is sampled by next-event estimation, with MIS if glossy, and in the light choice it weighs by the exact intensity towards each point (L5).
- **RSB**: `LGHT` of type 5 (80 bytes) and the `IESP` section with the file's text, once per profile; files and scenes without IES lights stay the same, byte for byte, and no pinned hash has moved. The engine says so in `rt_features` (bit 3) and the page writes an IES light as the spot that approximates it for an engine that does not say it (L5).
- `rt --write-l5-example`, a parity scene with its pinned hash and its parity block with `rt.wasm` in CI (L5).

### Interface

- **Section** section in the Scene inspector: a plane by click on the part and an axis (*X*, *Y*, *Z* or the surface normal), by two points or in numbers, with *Flip side*, *Cap the cut* and a switch; all undoable (Q1).
- The **Section** move of the timeline shifts the plane along its normal, in part sizes, with the clip's curve (Q1).
- *Fast* cuts and caps with three.js's clipping plane; selection, the selection box and the gizmo do not see what the cut has taken away. Two actions in the palette: *Section view: switch on or off* and *flip side* (Q1).
- ***+ Add light ▸ IES…*** stops being *coming soon*: it opens an `.ies` file (it can also be dropped on the window) and creates the light in front of and above the part, with the average brightness of the lit lights. The inspector shows the **profile name**, a **polar plot** drawn from the file (the C0–C180 and C90–C270 planes), the peak, the beam angle, **Change…** and a **multiplier** (× 1 is the level the light came in with). A file that cannot be read adds nothing and says why (L5).
- The profile **travels in the project** (`.repack`), in studios, in a saved setup and in the library, so it opens on another machine without the file. No manufacturer profile is shipped: everyone brings their own (L5).
- In *Fast* the IES light is a spot with the axis intensity and a cone taken from the angle at which the profile drops to half: an approximation, and the inspector says so; *Full* and the render use the whole file (L5).

### Tools

- `tools/lights-check.mjs` passes end to end again, in *Fast* and in *Full*: it activated the camera from the top-right menu looking for a text row exactly `Camera 1`, and since each row also carries the lens and the aspect ratio (and the pencil) that text no longer matched. Now it opens the menu through the only button in that corner with `aria-haspopup="menu"` and picks the row by its label (L4).

### Known limitations of this version

- *Fast* draws a glass's cap as transparent glass; *Full* and *Render* refract through it.
- A part with a material per face, a thin-walled glass or an open mesh are not capped; a closed solid with its faces inside out is capped by the engine and not by *Fast*.
- The *Fast* passes for the AI (depth, normals, identifiers) do not know the plane.
- Type C photometry only: a type B or A file is rejected (“export it as type C”).
- An IES light does not shoot caustic photons, like the point and the spot.

## v0.1.13 — 2026-10-16

Preview release with adaptive sampling and *Finish by noise* in the render
window. Everything from v0.1.2 to v0.1.12 stays the same.

### Engine

- **Adaptive sampling**: after 16 samples on every pixel, the engine distributes the following ones in 8 × 8 blocks according to each one's noise (the relative error of each pixel's mean, from the variance the film already carried), round by round, the same image with any number of threads, tiles or passes, equal in the browser, in the launcher and in `rt` (`--adaptive`, `--noise P`). A block that no longer receives samples keeps its mean. Without asking for it, the same pixels as before (E10).
- The denoise weights each pixel's variance by its own samples (E10).

### Interface

- *Render ▸ Quality ▸ Finish by* gains **Noise**: the render ends when every part of the image falls below the threshold (0.5–5 %, 1 % by default), with the samples as a cap, and the estimate comes from the last pass of the *Full* viewport (E10).
- The viewport meter says *Adaptive · min–max samples*, and the render's live view, the noise that remains against the target and the time the engine expects (E10).

### Known limitations of this version

- Adaptive sampling leaves, at equal time, 83–84 % of the uniform error in
  the test scenes (the target was 60 %): the current distribution rule gives
  no more and changing it is pending a decision. It is only used with
  *Finish by noise*; renders by samples or by time do not change.
- The time estimate for *Noise* comes from the last pass of the *Full*
  viewport with the same threshold; with *Denoise* on, the meter may show in
  its first line the samples of the filtered image.
- Those of v0.1.12 remain.

## v0.1.12 — 2026-10-16

Preview release with node materials working in *Full* mode and in renders
(what the bug report of 2026-10-14 asked for in its point 1.6). Everything
from v0.1.2 to v0.1.11 stays the same.

### Engine

- **Node materials work in *Full* and in *Render***: the engine runs the graph at every point of the surface, with the same numbers as the *Fast* view (noises, ramps, mixes, checks and stripes, images by their projection, Fresnel and *facing* with the real view, relief and normal map, curvature on sharp edges, the bevel weight, the opacity that also cuts out shadows, the emission). The editor's ten examples fall where *Fast* draws them (M3b).
- The engine says it does so (`rt_features` bit 1 in `rt.wasm`, `features` in the launcher's `/api/info`) and the page sends it the program of each node material; to an older engine, the mean value of each output, as until now. A scene without node materials gives the same pixels as before; with all its parts as nodes, a sample costs 41–47 % more (M3b).

### Interface

- *Inspector* and *Material editor*: the note on node materials no longer says *coming soon*; it says what *Full* and *Render* do (M3b).

### Known limitations of this version

- A graph's *Internal scattering* output is not read in the engine; a node material whose emission varies across the surface lights by the rays that find it, not as a sampled light (more noise in what it lights); caustics see it with its mean (M3b).
- The flakes of the example metallic paint come out darker in *Full* than in *Fast* (the *Normal map* node turns half of its normals inward): pending a decision. The wood example does not yet resemble the catalogue's *Wood* family, and there are no *Wood* or *Fabric* nodes (M3b).

## v0.1.11 — 2026-10-16

Preview release with improved ambient particles: dust shines against the
light, rain no longer speckles the product and particles cost less.
Everything from v0.1.2 to v0.1.10 stays the same.

### Engine

- **Dust that shines against the light**: dust motes, pollen and dust cloud scatter part of the light forward (a Henyey–Greenstein lobe, g 0.7, half of what they scatter: a proposal pending the verdict), so a light behind the product lights them in its beam; with side light they look almost as before (S4b).
- **Rain without dots**: drops and bubbles no longer make caustics; light crosses them straight, with their transmittance, in shadow rays and in paths that have already bounced off a matte surface, and the dots that rain left on the product with the side key light disappear. The camera (and what is seen through smooth glass and mirrors) still sees them refract (S4b).
- **Cheaper particles**: camera rays (pinhole or with blur) test only the particles of their piece of the image instead of walking their BVH, without changing a pixel; at each preset's density over the example bottle, a sample costs from 1.07× to 1.19× that of the scene without the effect, except rain (1.63×: its streaks cover a quarter of the glass frame) (S4b).

### Known limitations of this version

- **Rain** still costs about 1.6 times the scene without it per sample (the
  other effects, between 1.07 and 1.19): it is not the search for the drops
  but the light that passes through them; making it cheaper would change its
  look and is pending a decision. Inside the rain streaks under a side light
  some grain remains that cleans up with samples.
- How much light goes to the dust's forward lobe (half) is a proposal
  pending review; *Fast* does not show it.
- Those of v0.1.10 remain.

## v0.1.10 — 2026-10-16

Preview release with image textures, their mapping and labels in *Full*
mode and in renders (what the bug report of 2026-10-14 asked for in its
point 1.1). Everything from v0.1.2 to v0.1.9 stays the same.

### Engine

- **Image textures and labels in *Full* and in *Render***: the engine paints a material's six slots (colour, roughness, metal, normal or heights, alpha, emission) and its labels where *Fast* paints them, with the same projection (UV, box, planar, cylindrical, spherical), the same size in mm, rotation, offset, repeat and borders. Images carry mipmaps computed by the engine and are read with the ray's footprint (ray differentials at the camera, the path's cone afterwards); normal maps bend the normal over the bevel; alpha also cuts out shadows; a label puts its paper, with its roughness, its clear coat and the relief of its edge (M2b).
- The engine says what it reads (`rt_features` in `rt.wasm`, `features` in the launcher's `/api/info`) and the page sends the textures with their pixels only to an engine that reads them; a scene without textures gives the same pixels as before (M2b).

### Interface

- *Inspector ▸ Textures*: the note no longer says *coming soon*; *Fast*, *Full* and *Render* draw the textures and labels in the same place (M2b).

### Known limitations of this version

- A texture's size is still in mm and does not follow the solid's: it is a pending decision (`TRIAGE.md` 5.1). Node materials are still painted with the mean of their outputs until M3b.
- An emitter with an image is not sampled as a light (what it lights has more noise); caustic photons see the material without textures; the normals pass does not carry the normal map (M2b).

## v0.1.9 — 2026-10-16

Preview release with the live view of the selected render in the queue
(a request from the bug report of 2026-10-14). Everything from v0.1.2 to
v0.1.8 stays the same.

### Interface

- **Live view in the queue** (requested): a click on the row of the job being rendered opens its image while it is made, over the viewport (the results viewer in *in progress* mode), with the samples and seconds the engine reports, the row's state and progress; the chosen row is marked. A waiting job says it has not started yet and shows its image as soon as it starts; a finished one still opens its result, and the one that finishes with the view open becomes its result in the viewer. Closing it (`Esc`) or choosing another job makes the engine stop producing images: they are only made while being watched, at most every half second (U14).

### Desktop

- The launcher sends a render's frame **reduced** to a box (`GET /api/render/<id>?fit=<w>x<h>`, flag 512): the queue's live view receives only the pixels of its image and not the whole sums (U14).

### Known limitations of this version

- On the desktop the live image changes once per engine pass
  (1, 2, 4, 8, 16 samples…), not every half second; on the web the number of
  samples is the one each pixel already has (0 while the first pass fills
  the tiles). There is no zoom or 100 % in the in-progress view, and the
  thumbnail of the running row is still the icon.
- Those of v0.1.8 remain.

## v0.1.8 — 2026-10-16

Preview release with a single new feature: the window with a lens's elements
when the pointer rests on it (a request from the bug report of 2026-10-14).
Everything from v0.1.2 to v0.1.7 stays the same.

### Interface

- *Camera* ▸ **Lens**: when the pointer rests for a moment on a lens in the list, or when it is reached with the keyboard, a **window with its elements** opens beside it (requested on 2026-10-14): the lens cross-section (the same drawing as the section), its name, its source and the numbers the engine gives for it with the camera's focal length, aperture, focus and framing (focal length, aperture and T-stop, elements and groups, length, and the anamorphic adapter's squeeze). Over a *character* chip it opens that of the lenses of that character. While the engine answers it says *Asking the engine…*; without an engine (the web version without `rt.wasm`) it leaves the name and the source and says the engine is not loaded, with no invented numbers. It closes when the pointer or the focus leaves, with Esc and on choosing; it takes neither focus nor pointer. The *Lens* list is now the interface's own (arrows, Enter and Esc) instead of a browser `select`, which does not tell the page which entry the pointer is over; the character chips are no longer rebuilt on being pressed, so focus stays on the one that was pressed (O2b).

### Known limitations of this version

- The window is cut off on screens under about 550 px tall when a
  character has four lenses; it has not been tested against the desktop
  launcher (it uses the same service as the *Lens* section). The lens list
  is no longer a system dropdown: it does not search when typing.
- Those of v0.1.7 remain.

## v0.1.7 — 2026-10-16

Preview release with wood, fabric and edge bevel in *Full* mode and in
renders, rough materials that no longer lose light, scattering media and
chromatic dispersion of glass, the traced lens with the catalogue's 16
lenses, effect filters on the lens, the 88 setup thumbnails redone and the
fixes from the bug report of 2026-10-14 (click-to-focus, the colour of a
fabric in nodes, the `.repack` extension, the AI's attempts). It is the
first one reached with *Update from the app*. Everything from v0.1.2 to
v0.1.6 stays the same.

### Interface

- *Camera* ▸ **Filters** (O3a): up to three effect filters per camera, each with its type and a sentence about what it does, its strength and, depending on the type, tint, points and angle. Fast mode draws them as an approximation (and the meter says so); Full mode and the render, with the engine.
- In a glass's inspector, under *Walls*: **Internal scattering** (mm), **Scattering colour** and **Direction** (−0.9 to 0.9, backward / forward), with its help; the Fast viewport approximates it with a translucent diffuse and says so (E9b).
- **Nine new materials** (92 in total with those of L6's sets and E9c's glass): white HDPE, natural PP and frosted acrylic among the plastics; wax, glycerine soap, milk, orange juice, apple juice and cream among the others. Liquids do not wear (E9b).
- **Abbe number** in the glass inspector (0 to 100; 0, no dispersion), with its help; the Fast viewport approximates it with three.js's dispersion. New material: **Perfume crystal** (Abbe 40) in *Glass* (E9c).
- The 88 **setup thumbnails** are rendered again with this version's engine (E12's per-point light, E9a's energy, E11's denoise, E6's edge bevel on the heroes): the stray dots of `STRIP_EDGE`, `BLACK_ON_BLACK` and `WARM_COOL_CINEMA` are gone. The pool of **Gradient backdrop with a pool** (`GRADIENT_POOL`) goes up from 0.70 to 0.85 to remain at least twice as bright as the paper with the corrected materials (L6, E9).
- Wood gains *Scale*, *Ring contrast* and *Pores*; its *Ring density* counts rings per 100 mm, and the presets carry each species' own (oak 33: 3 mm). Its fields say that *Full* mode paints them; the *Fast* view shows its average colour (E6).
- **Knots** in wood: *Knots*, *Knot size*, *Size variation* and *Knot darkness*, placed with the material's *Seed*; the *Fast* view already shows where they fall. In bamboo, MDF and ebony they are disabled with a note (E6).
- The material's *Edge bevel* field no longer says *coming soon*: *Full* mode and renders draw it; the *Fast* view still shows the sharp edges, and the field's note says so (E6).
- Fabric gains *Threads per cm* (2–200, each fabric's own) and the *Twill 3/1 (denim)* weave; weave, density and relief are painted by *Full* mode, and the *Fast* view shows the weave's average colour (denim, indigo: its face is warp) (E6).
- *Camera* ▸ **Lens** (O2): *Simple lens* or **traced lens**, one of the catalogue's 16 chosen by character (*Clinical, Soft, Swirl, Vintage, Anamorphic, Macro, Wide, Tele*), with its source, its coating, the lens behind the anamorphic adapter, the soft lens's gap and the blades; what the engine computes for that camera (focal length, flange distance, f-number and T-stop, elements and groups, length, entrance pupil, distortion and light towards the corner) and the **lens cross-section** in SVG; in *Advanced*, the settings marked *non-physical* (distortion, vignetting, spherical character, breathing, chromatic aberration, swirl); **Save lens as…** to *Mine*. Fast mode draws its distortion and vignetting as an approximation and the meter says so.
- The **Coma comet**, **Focus breathing** and **Variable spherical aberration** bokeh types can now be chosen: they put their traced lens on the camera, with a thumbnail rendered by the engine (O2).
- With a traced lens, **a click lands on what is under the cursor**: click-to-focus, selection, the gizmo, light and camera glyphs and box selection follow the distortion the viewport draws, and the selection outline and the gizmo are drawn with it; when looking through another camera or a light the viewport no longer applies the active camera's lens (O2).
- **Click-to-focus** no longer undoes itself with the same click: the viewport finished the orbit gesture on releasing the button and returned the focus to the orbit distance (688 → 660 → 688 in the example, with the undo entry *Move the camera*). Now a click that does not move the view does not touch the camera, and an orbit drags the focus only if it was already at the orbit distance; it also applies to *Look through* a saved camera. The click measures from the camera that is seen, not from the active one (B1).
- **AI attempts counted** (the queue): the row says *AI · tile 2 of 4 · attempt 2 of 4* (the guard repeats at most 4 times per variant and there is no endless loop), and after a retry a second line with the guard's reason (*Attempt 1 did not pass: …*); the bar is divided by attempts, a quarter each, instead of getting close to the end at every retry. The launcher's log says *attempt k of 4 failed*. In the render window, the AI preview is no longer abandoned and restarted with each snapshot of the model manager (they arrive every 200 ms during a download): only when the installed models change or the store starts responding (B1).
- Switching a **fabric to *Nodes*** keeps its colour: the minimal graph averaged the two threads in equal parts, so denim went back to the bluish grey that E6 had corrected (and satin and microfibre drifted); now it uses the weave's average colour that the engine and the Fast view read (B1).

### Engine

- **Effect filters on the lens** (O3a): white, black and gold diffusion, glow, softening, net, star (4, 6 or 8 points) and streaks, as scattering of the camera ray at the pupil: with the strength's probability (1/8 to 2) the ray is deflected according to the filter's PSF (inverse-CDF tables), so the halo carries the bokeh and the focus and a light outside the frame veils the image; up to three stacked; the tint (gold, net, streaks) goes to the halo and the streaks, not to the image; the strength lengthens the star's streaks without widening them, the net leaves a short, faint cross, and the glow is a cloud of fine sparkles. Each camera sample is also connected, through the PSF, to a light the camera sees, weighted against the scattering (MIS): the same image with several times less noise around small lights (`rt --filter-noise` measures it). New fields at the end of `LENS`; without filters not a bit changes (O3a).
- **Rough materials no longer lose light** (E9a): the light that bounces several times between the GGX microfacets comes back (Kulla and Conty 2017's added lobe in metal, plastic gloss and clear coat; Turquin 2019's scaling in rough glass), with tables integrated by us. In a uniform white environment, a white metal of roughness 1 goes from 0.356 to 0.999, rough glass from 0.361 to 0.995 and white plastic from 0.918 to 1.000 (0.860 to 0.998 with clear coat). The diffuse layer under the gloss receives exactly what the gloss does not reflect (Kulla and Conty), also with roughness 0. Images gain light: the example 15.6 % of mean luminance, E5's scene 13.6 %, E5c's sky 13.2 % (E9a).
- **Scattering media inside solids** (E9b): a glass with *Internal scattering* is filled with a medium that scatters light inside (translucent plastic, wax, soap, milk, juice, cream), with a random walk through the interior, its colour and its direction per channel, and the light found where the walk exits. Scenes without media do not change by a bit. The same bits on the desktop and in the browser (E9b).
- **Chromatic dispersion of glass** (E9c): a solid glass with an *Abbe number* splits light into colours when refracting (each wavelength with its index, by Cauchy's law); a path picks a wavelength at the first dispersive glass and caustics are coloured too. Scenes without it do not change.
- **Procedural wood** (E6): the catalogue's 13 woods draw their rings (sawtooth, with each species' contrast, that meander and change width), their grain, their pores (ring-porous in oak and ash, diffuse in walnut or very fine in maple; none in pine or ebony) with their relief, and the roughness stretched along the grain; bamboo in strips with its bundles and nodes, mottled MDF and streaked ebony. Physical sizes: rings of 2 to 5 mm depending on the species, on any part; the pith never crosses the part (a ball does not show a bullseye). **Knots**: branches that cross the part from the pith, with the grain and rings surrounding them, their darker end grain, their bark pocket and their crack; pine brings four, cherry and walnut one. Own noise. New `PATN` section of the RSB (E6).
- **Edge bevel in shading** (E6): each material's *Edge bevel* radius rounds the normal near the mesh's sharp edges (more than 20° between faces, and open borders) like a fillet of that radius, in reflections and in shadows; concave edges, corners and curved edges included, also between the meshes of a part with per-face materials. Edges are searched once per mesh, with an own BVH; the measured cost is +3 % on the example bottle with its 0.3 mm bevel. The same bits with any number of threads and in the browser (E6).
- **Traced lens** (O2): the camera traces each ray through the real surfaces of a catalogue lens (spheres, planes, aspheres, cylinders, mirrors), scaled to the focal length and focused like the lens (unit, internal focusing, floating element, the anamorphic adapter with its own gap), with chromatic aberration in three bands, coatings as transmission (T-stop and tint) and what comes out by itself: distortion, vignetting, cat's eye, bubble or creamy, coma, field curvature, breathing. The engine tells the page and the launcher what it computes for the lens (focal length, image scale, flange distance, f-number, T-stop, distortion, relative illumination, the cross-section) (`/api/lens/info`). Camera rays cross the lens in batches of eight: the traced camera is 13.7 % of the example's render (0.25 µs per sample, the thin lens 0.19 µs). Scenes without a traced lens do not change by a bit (O2).
- **Procedural fabric** (E6): the catalogue's 12 fabrics (carbon among them) weave their warp and weft threads, round, that go up and down at each crossing and show their thread's twist, in plain weave, twill 2/2, twill 3/1 (denim), satin, canvas, knit (overlapping Vs) and felt; the relief tilts the normal and the gloss stretches across the thread on top. Physical sizes: each fabric's threads per cm (cotton 40, denim 24, satin 100, knit 4, carbon 5…), on any part, with a seamless box projection. `PATN` of type 2 (E6).

### Project

- The project is saved as **`.repack`** (requested): it is the same JSON, with another name. Earlier `.repack.json` files still open the same, from the picker, the desktop dialog or dropped on the window, and *Save* over one that was opened writes it where it is. The launcher writes `.repack` and remembers either as the last project. The installers do not associate the extension with the program (double click): that is left for packaging (B1).
- Earlier projects open the same and their glasses still have no medium; the engine scene's `MATL` record goes to 100 bytes (with E6's bevel, the medium and E9c's Abbe number) and earlier files are read as before (E9).
- A camera saves its traced lens by its catalogue key and what was changed (`optics.traced`); earlier projects do not have it and open the same. The own library gains **lenses** (O2).
- Saved projects show rounded edges in *Full* without touching anything: every preset instance already carried an *Edge bevel* of 0.25 % of the part's size (the Doctor's fix). A saved wood or fabric keeps its `ringDensity` and `threadCount`, which are now read as rings per 100 mm and threads per cm (up to 200). The bevel goes in byte 72 of the `MATL` record and the patterns in the new `PATN` section (E6).

### Known limitations of this version

- **Textures**, **labels** and **node materials** still show only in *Fast*;
  *Full* and the render use the mean of each output until the engine reads
  them (M2b and M3b).
- From the bug report of 2026-10-14, this version fixes what was confirmed
  (B1) and brings the traced lens (O2); the rest is classified in
  `TRIAGE.md` and awaits its phases (M2b, M3b, U14) or a decision. The AI
  attempts loop and the denoise that washes out colours could not be
  reproduced: the launcher's log and a scene are needed.
- The photographic verdict on O2's lens sheet (which lens gives which
  bokeh, the prescriptions and the assumed apertures, the anamorphic
  adapter's constants) is pending: the values are the proposed ones.
- Those of earlier versions remain, above all that the new desktop features
  **have not been tested on a real Windows machine** and that the first real
  AI image on a graphics card is still pending.
- Light leaves a medium as from a diffuse surface (the production approximation of Chiang, Kutz and Burley 2016): in a milk sphere under a side panel it stays 3.3 % brighter than the path that really refracts. There are no nested media (a liquid inside another), a solid with index 1 has no medium, and with a strongly marked direction (near ±0.9) it converges slowly (E9b).
- **A liquid inside a glass bottle** sees the lights through a thin, smooth wall (up to 5 mm, nearly parallel faces) as if the glass did not deflect them, an approximation that in a milk slab under a 3 mm plate stays 2 % below the exact path; through a thick base, of rough glass or with clear coat, light reaches it only through paths that find it at random (with grain at few samples) or, with *Caustics* on, through photons (E9b).
- Energy compensation approximates anisotropic lobes with the equivalent isotropic width and does not touch thin walls (E9a).
- Dispersion carries a single colour per path: around a crystal there is colour grain at few samples, and a light seen through it converges like a caustic. Shadow rays, thin walls around a medium and solids with a medium do not disperse (E9c).
- The traced lens paints each sample in one band (R, G or B): at equal samples the bokeh has about five times the variance of the thin lens's (the bands and the samples the lens stops), so it asks for more samples to converge; the thin lens's tilt does not apply to a traced lens (coming soon) and Fast mode approximates its distortion and vignetting with a radial curve (in an anamorphic, that of the vertical meridian) (O2).
- The *Fast* view does not paint the wood's rings or the fabric's threads, only their average colour (and the knots, darkened); at real size, the threads of most fabrics are finer than a pixel and are averaged in it. The clear coat of carbon and varnished wood follows the pattern's relief (M4), the technical mesh has no holes (M2b) and velvet has no sheen (S8) (E6).

## v0.1.6 — 2026-10-14

Preview release with textures and labels, the node-based material editor,
studio sets with photographic intent, improved thin lens with a bokeh
chooser, lens filters planned for the next one, TIFF and RAW output, the
aspect ratio in the camera, plugins with the first one for film, per-point
light choice, configurable exploded views and a new timeline, rigid bodies
with *Drop*, ambient particles, live *denoise* with strength and edge
smoothing, and updating from the app. Everything from v0.1.2 to v0.1.5
stays the same.

### Known limitations of this version

- **Textures**, **labels** and **node materials** show in
  *Fast*; *Full* and the render use the mean of each output until the
  engine reads them (M2b and M3b, under way). Knotty wood, bevel and
  thread-by-thread fabric (E6), energy, media and dispersion (E9) and lens
  filters (O3a) are done and arrive in the next version.
- **Particles**: dust against the light barely shines in the beam and rain
  under a hard key light speckles the product (both in S4b); they cannot be
  selected in the viewport; at 200,000 particles the render costs 3.2×, at
  the presets' densities about 1.1×.
- **Physics**: rigid bodies only; *Cloth* and *Liquid* say *coming soon*.
  While a simulation runs the viewport switches to *Fast*. With the playhead
  at 0 a part held by a recorded simulation shows its initial frame.
- **Film plugin**: closed licence, a preview of an app in development; the
  activation key is provided by its developer (the registry does not carry
  it: it is typed on install). The `film-0.1.0.rpk` package is an asset of
  this release.
- **Live denoising**: the launcher's lane is one thread; the refresh never
  exceeds one sample of the whole view. MSAA 8× has not been seen drawn
  (the Chromium here reaches 4×).
- **Update from the app**: the first real update is from this version to the
  next; the installation on Windows has not been tested on a real Windows
  machine.
- The 88 **setup thumbnails** were rendered before the per-point light
  choice (E12); they are redone in the next version.
- Those of earlier versions remain, above all that the new desktop features
  **have not been tested on a real Windows machine** and that the first real
  AI image on a graphics card is still pending.

### Desktop

- **Update from the app** (P5): *Settings ▸ Updates ▸ **Install and restart*** (and the same button in the status bar notice) downloads the new version, checks its SHA-256 against the release's `SHA256SUMS.txt`, installs it and restarts the application with it, without going through the browser. On **installed Windows** it runs the installer silently (`/S /LAUNCH`: it waits for the application to close, installs and opens it again); on a **portable** (Windows and Linux) it extracts the package next to the program and replaces the files in place —the executable in use is renamed to `.old`, `data/` and `portable.txt` are not touched, and if something fails halfway the old one stays where it was—, and the new version deletes the `.old` files at start-up. It only downloads from the application repository's releases (`github.com/<owner>/<repo>/releases/download/…`); a sum that does not match installs nothing. The row shows *Downloading… 45 % · 3.2 of 7.1 MB*, *Checking…* and *Installing…*, failures with their reason and *Retry*, and *Cancel the update*; closing *Settings* does not stop it. The web version keeps *Download*, which opens the version's page. The first update from the app will be from the version that carries this to the next (P5).
- The Windows installer, silently, waits up to 30 s for `repackshot.exe` to be free, does not touch the AI model choice nor recreate a desktop shortcut that was deleted, and with `/LAUNCH` opens the application when finished (P5).

### Interface

- *Camera* section ▸ **Bokeh** (O1): the 20 bokeh types with a thumbnail rendered by the engine itself (twelve out-of-focus points of light on black); those that need the traced lens or wave optics say what they expect. Variants (straight or curved blades, stars, heart, holes…), *Plain disc* to go back to the usual thin lens, and **Advanced optics**: blades, roundness, rotation, profile and intensity, obstruction, cat's eye, anamorphic, tilt and its axis, horizontal and vertical shift (Fast mode moves the framing), and, marked *non-physical*, chromatic aberration and swirl. All undoable; earlier cameras open the same.
- **The question about unsaved changes** gains **Save as…** (with the dialog) in all its uses —closing, *New*, *Open* and updating—: *Save · Save as… · Don’t save*, and *Cancel* or `Esc`. *Save* and *Save as…* continue only if the project was really written. In *Settings*, `Esc` cancels an open question instead of closing the window (P5).
- The viewport's camera list (top right) shows each camera's lens (*85 mm · f/5.6*) and a **pencil** per row that opens that camera's card in the inspector (name, *Activate*, *Look through*, lens and position) with the *Cameras* tab open; and the *Camera* section of the scene inspector says **which camera it edits** (the active one, by name), with the same pencil and a note that each camera has its own lens and position (reported: it was not visible that *Camera 1* was being edited).
- **Node-based material editor** (M3a): a material can be **Simple** (its family's parameters) or **Nodes**, a graph of nodes edited in the new **Material editor** window (*Nodes…* in the inspector, *Material ▸ Edit with nodes…* in a part's menu, the palette). Canvas with zoom and pan, cards that are dragged with a sphere of what each node gives, sockets with a shape per type (number, colour, vector, normal), connections by dragging that reject types that do not match and loops, saying why, **Add node** with search, selection by click and by box, *Duplicate*, *Delete*, shortcuts, and the node panel with its parameters and inputs. Nineteen nodes: *Material output*, *Image texture*, *Mapping*, *Noise* (Perlin and simplex), *Gradient*, *Checks*, *Stripes*, *Colour ramp*, *Mix*, *Math*, *Fresnel / layer weight*, *Curvature*, *Value*, *Colour*, *Separate* and *Combine RGB*, *Invert*, *Normal map* and *Bump*; and **ten examples** (plastic with a label, brushed metal with scratches, marble, leather, wood with two noises, dirty glass by Fresnel, checks, metallic paint with flakes, glazed ceramic, stripes). Switching to *Nodes* gives the minimal graph and going back to *Simple* from it is exact; from a richer one, it asks. All undoable, one entry per edit (M3a).
- The **Fast** view draws node materials with 512 × 512 maps evaluated in workers (before, a 128² one); the inspector and the editor say on which surface (the UVs, their projection, or a front cut for what reads 3D coordinates) and what they approximate (Fresnel at 60°, curvature omitted, the mean value of outputs without a map). *Full* and *Render* use the mean value of each output until the engine evaluates graphs (*coming soon*, M3b) (M3a).
- **Image textures** (M2a): a material's inspector gains the **Textures** section, with six slots —*Colour*, *Roughness*, *Metal*, *Normal*, *Alpha* and *Emission*—, each with its preview, *Load…* (PNG or JPEG; the system dialog on desktop) and *Remove*, and how its image is read (channel, invert, normal or height map intensity, alpha cutoff and threshold, emission tint and intensity); and a common **mapping**: *Projection* (*UV · Box · Planar · Cylindrical · Spherical*), axis, UV set, size in mm with *Fit to the part*, rotation, offset, repeat and borders. All undoable, a drag one entry (M2a).
- **Labels** (M2a): *Add label…* picks an image with alpha, and a click on the part with a drag places it there (flat from the surface normal, upright) with its width; several per material, in order (*Bring forward*, *Send back*), with width, rotation, reach and its finish (roughness, clear coat, paper relief); **Move label** slides it over the surface (M2a).
- The **Fast** view draws all the slots, the five projections (box blends three axes, cylindrical and spherical with no visible seam) and the labels, with mipmaps, over the usual look (lights, environment, shadows, outline). *Full* and *Render* paint them when the engine reads them (*coming soon*, M2b) (M2a).
- The **import sheet** gains the **Textures** section: how many images are saved and how much they weigh, and each one that is not, with the reason (M2a).
- **Denoise** in the top bar, to the right of *Fast · Full* (shortcut `D`): the *Full* viewport's live denoise. It is the same switch as the meter's button and as the *Viewport* part of *Advanced ▸ Denoise*: one single truth, the project's, undoable and saved with it. In *Fast* it shows disabled (*Applies to Full mode*). The *Fast and Full* step of the guided tour names it (U11).
- **The *Full* viewport denoises as it accumulates**: switching it on cleans what has accumulated at once (also with the image already converged) and switching it off shows the noisy image in the next frame, without starting over; while rendering, the clean image is refreshed as often as a denoise costs (at least every `max(2 × its cost, 0.5 s)`) and is never more than one denoise old. Before, it was refreshed at the start, at the end and only when three times what the last one cost had passed, and in between it fell behind (U11).
- *Advanced ▸ Denoise* gains **Strength** (0–100 %, 100 % by default): how much of the filtered image is delivered, blended with the noisy one per channel in linear light. A single control for the render and the *Full* viewport; at 0 % nothing is filtered. Undoable and saved in the project; earlier projects open at 100 % (U11b).
- **Settings ▸ Render engine ▸ Edge smoothing**: two lists from less to more cost. *Fast mode*: *None · MSAA 2× · MSAA 4× · MSAA 8×* (4× by default; the line says how far the device reaches and what it draws with). *Full and render*: *None · Standard · Soft · Fine · Fine + edges ×2 · Fine + edges ×4*, each with its sentence (*Fine* by default, which costs the same rays as *Standard*, the previous one). They are application settings (on desktop, in `settings.json`), not the project's. The meter states the filter when it is not the factory one (*Filter · Standard*, for example) and *Fast*'s multisampling when it is not 4× (E11).
- **Drop** (S2): in the context menu of a part, a group or a model (in the tree and in the viewport), in the *Part* and *Physics* sections of the inspector and in the palette. What is selected falls onto the floor and onto what lies below it and the simulation stops by itself when everything is still; the whole fall is one undo entry (S2).
- The **physics bar** (S2), a drawer of the bottom bar next to *Animation*: *▶ Start · ⏸ Pause / ▶ Resume · ■ Stop · ↺ Reset*, the simulated time and the awake bodies as the simulator counts them, and the state (*Stopped* by default, and how it ended). *Pause* freezes what is seen, *Stop* confirms the pose and *Reset* undoes it as another undo entry (S2).
- Inspector ▸ **Physics** (S2): role (*Static · Dynamic*; *Cloth* and *Liquid*, coming soon), density in kg/m³ (the material family's, or own), friction, bounce and, on a group, *As parts* (S2).
- The **Doctor** warns of a dynamic part that starts passing through the floor, and raises it (S2).
- **TIFF and RAW (DNG) output** (U12): the render window offers **TIFF** —uncompressed, with *8-bit*, *16-bit* (sRGB) or *32-bit float* (linear light with the render's exposure, like EXR), with a transparent background and the window's DPI as resolution— and **RAW (DNG)** —a linear floating-point DNG 1.4 that a raw developer opens like a camera's, with all the render's latitude and no alpha—, each with a help line. The name ends in `.tif` or `.dng`; the results viewer and thumbnails use an 8-bit PNG copy of the same render (browsers show neither TIFF nor DNG); *Save again* writes the file. Old settings open the same, and *Preferences ▸ Render ▸ Format* offers both (U12).

- **The image's aspect ratio belongs to the camera** (U13): each camera carries its own —*3:2*, *4:3*, *16:9*, *1:1*, *5:4*, *4:5*, *9:16*, *21:9*, *2:1*, panoramic *65:24* or *Custom* with its `w : h`—, in an **Aspect ratio** row of the Camera section and of each camera's card (undoable). The **viewport frame** follows the camera being seen, the chip at the top right states the ratio with the size (*16:9 · 1920 × 1080*) and the camera list puts it after the lens. The **render window** reads and writes the same one: in an image the width is kept and the height comes from the active camera's ratio; a size that breaks it (both sides, or one with the padlock open, or a size preset of another ratio) rewrites it on the camera and the window says so in one line (*Camera 1's aspect ratio becomes 4:3*). *New from the current view* copies the ratio; each camera keeps its own when the active one changes; a job for another camera comes out with that camera's height. The animation keeps its own size and the Doctor gains **Animation aspect ratio**, which warns of shots whose camera has another ratio (and fixes it).
- **Ambient** (S4a): the *Scene* tab gains the **Ambient** section, between *Environment* and *Camera*: airborne particle effects —*Dust motes*, *Pollen*, *Rain*, *Snow*, *Dust cloud*, *Ash*, *Rising bubbles*, *Falling confetti*— added from a gallery of cards (*Haze*, *Light shafts* and *Low fog*, *coming soon*), with eight always-visible photographer controls (amount, size, energy, chaos, wind and its direction, gravity, variation, seed with *Shuffle*) and a folded *Advanced* with everything else (region, band, shape, fall, spin, trail, turbulence, cloud, material, tints, *Freeze at*, visibility, cap). All undoable. The *Fast* viewport draws up to 50,000 particles per effect with the engine's own simulator (or the region's box without `rt.wasm`, and the meter says so); *Settings ▸ Render engine ▸ Particles per effect* sets the cap (automatic: 100,000 in the browser, 1,000,000 native) and the Doctor warns of what exceeds it.

### Plugins

- **Settings ▸ Plugins** (P6): the plugins of Repackshot's registry, each with its logo, publisher, version, size, summary, the **Closed licence** tag, its page and the sentence *This plugin's code is closed; Repackshot's licence does not cover it*; **Install**, **Update** and **Remove**; the **activation key** asked for in its row when the registry does not say where to ask for it; **Install from a file…** (`.rpk` and its key); its full licence and third-party notices, expandable (P6).
- **Render window ▸ Plugins** (P6), after the AI: one block per plugin, drawn from its manifest: recipes by their categories, its controls by groups, a **preview** of the current result through the plugin (at 480 px, 300 ms after the last change, cancellable) with the numbers the plugin itself gives and the measured time, and **Apply**, a new result in the viewer with its provenance, saved as *<source>_<plugin>.png*. Each plugin's settings belong to the project: undoable and saved with it (P6).
- **The first plugin: aintfilm · film simulation** (P6): the film engine of aintfilm, the photo-editing and film simulation app from the same developer, in development (a preview): 51 films, their colour alone, 8 grains, 13 diffusion filters and 4 lens characters, with their public names; the controls of its recipe editor (negative format, exposure and push, colour, contrast, saturation, warmth, print or scan, grain, halation, diffusion, lens, grain engine, seed). An EXR comes in as linear light, without going through 8 bits. Closed licence; downloaded as an asset of the v0.1.6 release (P6).
- The `.rpk` package (P6): header in the clear and content encrypted with AES-256-GCM; it is stored encrypted on this machine with its key kept apart and only decrypted in memory. `tools/plugin-pack.mjs` packs a plugin (P6).
- **The recipes, a carousel** (P6): one card per recipe with its image —the plugin's test scene (for the film one, a perfume bottle next to a lit lamp in a dark room) through that recipe—, its name and its category; it scrolls sideways with the wheel and is chosen with the arrows. The images are made once on each machine. Before the first render, the preview shows that test scene (P6).
- **Filters and slider in the recipe carousel** (P6b), as in the film search of the aintfilm app: chips of **Type** (colour, B&W, slide, cinema), **ISO** (≤ 100 · 200–400 · ≥ 800) and **Group** (films, a film's colour, grain, diffusion, lens), which combine, with the count (*23 of 127 recipes*); the chosen recipe stays in view, first and marked, even if the filters leave it out, and the filters are saved with the project. Below the carousel, a slider to go through the recipes, tied to its scrolling, with the chosen one marked (P6b).
- **Apply to render jobs** (P6): a plugin can also pass every image the queue renders; in an animation, each frame with its seed (*seed + frame*), so the film's grain changes from frame to frame as in a real film (P6).
- The film plugin's logo is the plugin owner's: the 35 mm cartridge in dots, with the tongue in three greys (P6).

### Animation

- **Configurable exploded views** (N6): the exploded view (`EXPLODE`) gains three geometries —**linear** along Z, X, Y or an own direction, *separate* (each part on its side of the centre) or *stack* (all in the same direction, in their order: the classic exploded view of a package); **radial**, moving away from an axis; **spherical**, moving away from a point— and the **hierarchy** (parts, one level with groups as blocks, or all levels in stages), with distance in × size or mm, equal or by-distance spacing, proportional to the part's size, centre (the assembly, a part, the pivot or a point), order (at once, by distance or by depth, with overlap), **smoothness** in a single control (from linear to very smooth), **exceptions** that do not move (*Pin in the exploded view* in a part's menu), keeping the orientation or tilting the parts, and the model or a group as target. A set's parts are not exploded (N6).
- Any animation can be **reversed** (a reversed exploded view assembles: it starts apart and ends together) and **repeated** n times; splitting one at the playhead leaves two halves that follow one another (N6).
- **Three-zone timeline** (N6): on the left the tree of what is animated (one row per target with its animations and its short phrase, *+ Animate Cap…* on each), in the centre the ruler in seconds and frames, the playhead and the bars, which are dragged and stretched with **snapping** to the edges of the others, the playhead and the seconds (`Shift`: free), with multiple selection, collapsible targets and the camera track with its shots; on the right the properties of the chosen animation, with its one-line header (*Cap · Spherical exploded view · 1.5 × size · 0–3 s*), its controls and the curve with its preview. Choosing an animation highlights its target in the viewport and draws its track (orbit arc, arrow, exploded-view vectors, spin axis); choosing a part marks the rows that move it. Keys: `Space`, `Home`/`End`, `←`/`→` (`Shift`: ten frames), `Del`, `Ctrl D`; *Loop* and zoom in the header (N6).
- Exploded views saved before are read **exactly the same** (the `RADIAL` key is still the spherical one; the new radial is `CYLINDRICAL`) (N6).
- **Every simulation is recorded in the animation** (S2): each falling body receives a **Simulation** clip (`PHYSICS`) on the timeline, which grows frame by frame while it runs, with the playhead behind it; it moves in time, stretches to slow it down, repeats and reverses like any other, is saved with the project and follows the node if it is moved afterwards. The still photo uses the playhead's frame (S2).

### Import

- glTF and GLB bring their **materials with their maps** read from their JSON (base colour, metal-roughness, normal with its scale, emission with its factor and `KHR_materials_emissive_strength`, alpha with its mode and threshold; transmission, IOR and clear coat from their extensions; `KHR_texture_transform`); OBJ reads its **`.mtl`** and their images (with `-s`, `-o`, `-bm`, `-clamp`, `-imfchan`); FBX, Collada, 3MF, USD and 3DM, the maps their reader loads. The images and libraries a model names are searched among the files **chosen or dropped with it**; *Import model…* allows choosing several (M2a).
- **UVs** are kept, also a **second set** (glTF `TEXCOORD_1`), and the file's per-vertex normals (M2a).

### Project

- Each node's *Physics* section and the `PHYSICS` clips (baked track in base64 and anchor) are saved in the project; an earlier project opens the same and the schema stays at 2 (S2).
- Cameras save their aspect ratio (`aspect`); an earlier project takes it from the render size it saved (the preset that fits within 0.5 %, otherwise *Custom* with those pixels) and keeps that size (U13). Opening a project recomputes the Doctor's checks with this version's catalogue, also when reading only the state.
- A material's **graph** travels in the project (with its version) and in the library (without its images, which belong to the project); a saved graph opens identical. Earlier projects open with their materials in *Simple* (M3a).
- Texture images **travel in the project** as they are (PNG or JPEG, base64), once each, under an id that names their content: a saved and reopened project comes back with the same bytes. Up to 16 MB per image and 64 MB per project. Earlier projects open the same (M2a).
- *Ambient* effects are saved with the project as parameters (the particles are not: they are evaluated); an earlier project opens with none (S4a).

### Engine

- **Improved thin lens** (O1): new, optional `LENS` section of the RSB, right after `CAMR`. Round diaphragm or one of 3 to 18 straight or curved blades with their rotation, or a mask (stars, heart, several holes…) sampled by its 2D CDF; pupil texture (dust, streaks, mesh, onion rings); pupil profile (uniform, bright centre, bright ring, apodised), central obstruction, approximate cat's eye (with the vignetting that goes with it), 1.33× and 2× anamorphic squeeze (the image comes out desqueezed), shift and **tilt with a Scheimpflug plane of focus**, and, as artistic settings, chromatic aberration by three bands (each sample one band, stratified, without moving the focus) and swirl. Everything sampled with its exact density, without rejection, deterministic on any platform. A scene without `LENS` renders bit for bit as before (O1).
- **Per-point light choice** (E12): next-event estimation chooses the light each time by what can illuminate the point being shaded (Conty Estevez and Kulla's bounds, HPG 2018), not by its flux over the whole scene. A small light near its paper —the pool of STRIP_EDGE, BLACK_ON_BLACK or WARM_COOL_CINEMA— stops seeding white sparks on the paper: under the light it is chosen 21–48 % of the time instead of 0.08–0.3 %. With a single light the image is the same, bit for bit; the shadow catcher and caustics still choose by flux (the shadow catcher keeps its look); the same bits with any number of threads and in the browser (E12).
- **`rt-phys`**, the own rigid-body simulator (S2): extended position-based dynamics (XPBD, Müller et al. 2020) at 240 steps per second with 4 substeps, convex hulls by an own quickhull (or oriented box) and exact spheres, contacts by separating axes against hulls, triangles and the floor, Coulomb friction with anchors and torsion, restitution, rolling resistance and sleeping. Deterministic: the same pose hash with 1 and N threads and in wasm. A thousand spheres settle in 1.7 simulated seconds (S2).
- `rt-wasm` exports the simulator (`phys_new`, `phys_step`, `phys_poses`, `phys_awake`, `phys_settled`, `phys_hash`…), which runs in a worker of the page's own (S2).
- The **contract of graphs with the engine** is written for M3b (`ARCHITECTURE.md` §5.2 quater): the linear program (f32 and vec3 registers, six-word instructions with stable codes, constants, image table, outputs, their byte form), each instruction in f32 with its order of operations, the noise (corner hash, Perlin 2002 gradients, simplex, octaves) and the 1000 points of the cross test, with the values of the ten examples pinned in the TypeScript interpreter (M3a).
- The **RSB contract of textures** is written for M2b (`ARCHITECTURE.md` §5.2: `IMGS` section, `MATL` texture block from byte 100, UVs in `MESH`); the writer produces it only when asked, and until then the bytes of any scene are the same as before (M2a).
- **Viewport setting of the denoise** (`Preset::VIEWPORT`): three à-trous passes instead of five and a 3 × 3 spatial variance below four samples, with its own 24-row halo. Against 1024-sample references, from 8 samples its error stays within 3 % of the full filter and at 4 samples between 3 and 11 % above, in 60 % of the time on one thread and 40 % by bands. The final render and `rt` keep the full filter and its bits (`0xab15f290`) (U11).
- The launcher denoises the viewport in a lane of its own, a thread that takes one of the viewport's threads while it works (never one of a final render), with passes of about as long as a denoise lasts; the web does it with the viewport's workers by bands, between tile and tile. The launcher's frames carry their image number and the viewport follows it without asking for the sums again if they did not change (U11).
- `RNDR` gains `denoise_strength` at the end (56 B; without it, 1: the usual hashes) and the engine blends `noisy × (1 − s) + filtered × s` (`rt_post::denoise::blend`, `denoise_rows_at`); at 0 it does not run the filter. `rt --denoise-strength <S>` and `rt_denoise_with(preset, s, …)` in wasm (U11b).
- **Pixel filters** by importance sampling: centre, 1 px box (the usual one), 2 px tent and 3 px Blackman–Harris (inverse CDF tabulated in `f32`, no trigonometry at render time), and **extra samples on edges** (×2, ×4): pixels whose neighbour sees another part, another material or another depth, from the central rays, take `k` samples by index and add their mean; the same image with any number of threads and any tile cut. `RNDR` gains `pixel_filter` and `edge_supersample` at the end (64 B; without them, the earlier image); `rt --pixel-filter none|standard|soft|fine --edge-samples K` and `rt --write-e11-example` (E11).
- `rt-core::tiff` and `rt-core::dng`, the output's TIFF 6.0 and DNG 1.4 writers, with `std` only and from the public specification; the interface writes the same bytes (`encodeTiff`, `encodeDng`), with the files in `tests/fixtures/tiff/` as parity test. `rt` writes `--format tiff` (with `--bits 8|16|32`) and `--format dng`, or by the extension of `-o`; the launcher saves those results and allows writing `.tif`, `.tiff` and `.dng` (U12).
- **Stateless air particles** (S4a): new `rt-sim` crate (each particle is a pure function of seed, id and instant, in closed form, with curl-noise drift and death at the floor); RSB section `FXAM` with each effect's parameters (192 B, `ARCHITECTURE.md` §5.2); spheres with stable intersection, discs and capsules with their BVH in `rt-core`, a minimum size of 0.35 px for camera rays that preserves energy, visibility to camera, in reflections and in shadows; `rt_particles_eval` in `rt.wasm` for the viewport, and `rt --write-ambient-example`. Without effects, the pixels of any scene do not change.

### Light

- **Studio sets** (L6): 16 new setups, the **Sets** style, the first in the catalogue, which bring, besides the lights, what the product reflects and what it rests on: white, black and silver **cards** outside the frame, a **background** (colour, **gradient** or infinity sweep that receives light and shadow), a **floor** (glossy black or white acrylic, black mirror, matte or the shadow catcher), a **pool of light** behind the product, an exposure offset and the dome's strength. Each with its photographic reason in the help of its thumbnail: *Long strip and black edge*, *Dark field*, *Bright field*, *Infinite white*, *Light box with blacks*, *Family of angles*, *Grazing with fill*, *Black on black*, *Warm window*, *Liquid backlight*, *Warm-cool cinema*, *Colour pop*, *Gradient backdrop with a pool*, *Mirror floor*, *Overhead* and *Silhouette with halo* (L6).
- Applying a set is one undo entry; another setup replaces its decoration without touching your parts, *Reset setup* removes it and *Create studio* fits it again. The set's parts do not count for the part size, the framing or the Doctor, and can be switched off one by one in the *Light* section. **Use the set's camera** puts the view it is designed for (L6).
- The 15 studio product types **are a set**: *Create studio* (and *The product type's own*) puts its lights, its background, its floor, its cards and its pool of light, and the example or the imported model arrive already dressed (jewellery, *Light box with blacks*; watchmaking, automotive and tool, *Family of angles*; perfumery and cosmetics, *Long strip and black edge*; electronics, *Black on black*; appliances and medical instruments, *Infinite white*; indoor furniture, *Warm window*; footwear and textiles, *Grazing with fill*; optics, *Bright field*; standard and packaging, *Gradient backdrop with a pool*). The other setups look on them the same as before. Outdoor furniture keeps its sun (L6).
- The 88 **setup thumbnails** are now rendered by our engine, each set on the object it is designed for and the earlier setups on that of their style; those of the sets, twice as large (L6).

### Materials

- Five new materials for the sets: *White card*, *Black card*, *Glossy black acrylic* and *White acrylic* (with the slight haze of a real sheet) and *Black mirror* (the silver card is the *Brushed aluminium*) (L6).

### Environment

- **Gradient** background: two colours, top and bottom of the frame, in the preview and in the engine (L6).

## v0.1.5 — 2026-10-14

Preview release with own caustics and denoising, own lights that move in the
viewport, the AI's own prompt and variants, and a guided tour.
Everything from v0.1.2 to v0.1.4 stays the same.

### Engine

- **Own *denoise*** (E5b-1): an à-trous filter with edge stops (Dammertz et al. 2010) with the luminance stop guided by SVGF's variance (Schied et al. 2017), guided by the albedo, normals, depth and ids of each pixel and by its variance, which the film now accumulates; it never blends two parts. At 4 samples per pixel the error against a long render drops to between 4 and 20 % of that of the unfiltered image in the contact sheet's scenes. The same bits on the desktop and in the browser (E5b-1).
- **Caustics** with a progressive photon map (SPPM, Hachisuka and Jensen 2009, in Knaus and Zwicker 2011's form): light that passes through glass or bounces off polished metal onto the floor, the shadow catcher or a matte part arrives by photons and not by the tracer's noisy paths (also what lights the scene after a diffuse bounce, which gave sparkles), without being counted twice; the shadow of solid glass is no longer black. Deterministic with any number of threads (E5b-1).
- **Points and spots** in the integrator (`LGHT` 3 and 4): a sphere of uniform radiance sampled in its cone of directions (a point, by position), the cone with *smoothstep* transition as in the preview, visible to camera and in reflections with MIS; a narrow spot aimed at the scene is chosen like its point, so its circle of light does not come out noisy. Bit 2 of `LGHT.flags`: **no shadow** (L4).

### Interface

- Render window ▸ *Quality* ▸ **Caustics**: *Automatic* (default: on with glass or polished metal and a small light) · *On* · *Off*; in *Advanced*, **Caustic quality** (*Low · Medium · High*), **Denoise** (*Off · Viewport · Render · Both*, *Both* by default) and **Also save without denoise** (E5b-1).
- The *Full* viewport's meter says *Denoised* and *Caustics · N photons per sample* when the engine does so, and its *Denoise* button switches the viewport filter on or off (E5b-1).
- **Own lights** (L4): *+ Add light* in the *Lights* tab (and in the header's *Add ▸*, the viewport's right click on empty space and the palette) adds an **area** (rectangle, disc or sphere), a **point**, a **spot** (cone and transition) or a **sun**, in front of and above the part, switched on, selected and with the average brightness of the lit lights; *IES* is still *coming soon* (L5). Duplicate, delete and aim in the selected light's row; *Aim a light here ▸* in a part's context menu.
- A light's inspector has everything: name, type, shape, size or radius, azimuth, elevation and distance, **X, Y, Z coordinates**, **Aim at…** (the product's centre, a point, a part), rotation, spread, cone and transition, sun disc, temperature or colour, **power in watts with its lumens** (or lux), visible in reflections and to camera, **casts shadow**, on, *Place by reflection*, **Place on surface**, *Look through*, *Duplicate* and *Delete*. It no longer says *coming soon* (L4).
- **Save setup as…** also saves the own lights (type, target, rotation, transition, shadow); applied to another product type it keeps that type's total irradiance and the split between lights. **Reset to the setup** removes the own lights (L4).
- **Lights and cameras in the viewport**: achromatic glyphs (the panel's outline, the sphere, the point, the spot's cone, the sun's arrow, the pyramid of each saved camera) while the *Lights* or *Cameras* tab is open or one is selected; the view bar's **Lights and cameras** button, to the left of *Move*, shows or hides them. A click on a glyph selects it and **Move** moves and turns it (the light with its aim handle, the camera with its target), one undo entry per drag (L4).
- **Look through** (`Ctrl/⌘ ⇧ L`, the view bar's or inspector's button, double click on the glyph): the viewport looks from the selected light or camera, in *Fast* and in *Full*, and Orbit, Pan and Zoom move it (the light aims where the viewport looks); a locked camera does not move; `Esc` returns to the active camera (L4).
- **Guided tour** (U10): a layer of its own that goes through the screen zone by zone —application menu, tree and selection levels, view tools, *Fast* and *Full*, the inspector (product, light and setups, environment and sky, camera and focus, materials), the *Lights*, *Cameras* and *Studios* tabs, *Add ▸ Primitive*, the render window (queue and AI), the results and *Settings* section by section— with a short text per step, *Next · Back · Skip*, progress dots and the keys `→`, `←` and `Esc`; in Spanish and English, achromatic, and the steps open what they need (the render window, Settings, the tab, the drawer) and leave it as it was. It appears by itself on the first start and from *Help ▸ Guided tour*; *Skip* counts as seen, and it is remembered in the settings document (the data folder on desktop).
- The application menu gains **Help ▸** with *Guided tour*, *Guide*, *Keyboard shortcuts* and *About*.

### Project

- A project saves the own lights with their target, rotation, transition and shadow; earlier projects, studios and libraries open the same, with their lights aiming at the product's centre (L4).
- The AI settings of the render window and of each job also save the own prompt and the number of variants; an earlier project opens with no prompt and one variant (X4b).

### AI post-processing

- **Runtime notice** (U10): with a model installed and no runtime (or with the download paused, or not starting, or without Microsoft Visual C++ on Windows), the render window's AI section and *Settings ▸ AI post-processing* say so with an **Install** button (the same flow as the *Runtime* row), and the status bar carries a discreet note once per session. Without a model, or with a runtime that starts, they say nothing.
- **The installer also asks for the runtime** (U10): when choosing some model in the *AI models* step the runtime recommended for the machine is ticked (Vulkan with a graphics card, CPU without one: the same rule and data as the application), it can be unticked, and the launcher downloads it on the first start along with the models. The portables' first-start selector offers it the same way. What the installer chooses in *Run on the processor* becomes *Settings ▸ AI post-processing ▸ Run on*.
- **Own prompt** in the render window's *AI post-processing* section: a multi-line field (up to 400 characters) to describe the light or the mood; it goes with the job (it is saved in the project, undone in one go on leaving the field and each queue job carries its own) and is added at the end of the scene's prompt, without replacing it; the fixed negative stays the same. If the model in use does not accept a text prompt, the field shows disabled with the reason and nothing is sent (X4b).
- **Variants**: a number from 1 to 8 (1 by default) next to *Another variation*. A job with N variants does a single engine render and N AI passes with consecutive seeds, with the model loaded once; the queue says *AI · variant 2 of 4 · tile 3 of 4*; each variant carries its guard report and its file (`_AI`, `_AI_2`, `_AI_3`…). Stopping halfway keeps the render and the finished variants. The section warns of the estimated AI time once it has been measured on this machine (X4b).
- The results viewer shows a **strip of thumbnails** of the variants under the header: the chosen one is the one the divider compares with the render, with its report; *Save this variant* and *Save all*. The queue and the history say how many AI images each result has (X4b).
- **System prompt** in *Settings ▸ AI post-processing*: a few general words for all images, which go before those of the scene and the job's own prompt, with *Restore default*. The guard's protections do not depend on it. For a model that reads few tokens (SD 1.5: 77) its short version is used while it has not been changed, and what does not fit is trimmed starting with the own prompt, then the scene and lastly the system one, with a line saying what was left out (X4b).
- An imported model declares in its `model.repackshot.json` whether it follows a text prompt (`capabilities.textPrompt`) and how many tokens it reads (`capabilities.maxPromptTokens`); the import form asks for it (X4b).

### Fixes

- Tests only, no effect on the application: the launcher test that follows a tiled post-processing demanded that the response to the job say *waiting*, and with the machine heavily loaded the job had already started; now it accepts any state before the first tile.

### Known limitations

- **The AI is still untested on a graphics card**, now also with the own prompt and the variants. With SD 1.5 (77 tokens) the own prompt almost never fits: the token count is prudent and runs out of room before the model does (X4b).
- With *Compare with…* (another result), choosing a variant in the strip only changes the report line (X4b).
- **The installer page with the runtime has not been seen on a real Windows machine**: it is built and a test checks its script, but the installer cannot be run here. Anyone updating sees the guided tour once, as on a first start, and the runtime notice appears when a model is already downloaded, not while it is downloading (U10).
- IES profiles are still *coming soon* (L5). Points, spheres and spots shoot no photons: they give no caustics (L4, E5b-1).
- **Caustics**: only from *glossy* area lights, the sun and emitters, not from the environment; the gathering radius is one per pass, not per pixel; the highlights of a small light seen through polished glass still come from the tracer and take long to clean up; with a transparent background the shadow catcher picks up no caustics. They cost about 24 % more time (E5b-1).
- **Denoising**: it filters colour without separating direct from indirect light, does not act on reduced-resolution frames while the view moves, and the firefly clamp loses some energy where there are any. At 1920 × 1080 it takes a few seconds (E5b-1).
- Those of v0.1.2 to v0.1.4 remain, above all that **none of the new desktop features has been tested on a real Windows machine**.

## v0.1.4 — 2026-10-13

Preview release with AI post-processing working end to end
on the desktop, the own physical sky, primitives and the scale
tool. Everything in v0.1.2 and v0.1.3 stays the same.

### Engine

- **Own physical sky** (E5c): the default daytime sky has the functional form of Hošek and Wilkie (2012) with coefficients fitted by us to our own spectral simulation of the atmosphere (spherical layers, molecules, haze, ozone, ground), in a clean room. Preetham's remains as *Classic*. The Fast mode preview draws the same sky as the engine, bit for bit (E5c).

### Interface

- *Environment* ▸ *Sky* debuts **Model**: *Physical* (default) or *Classic*; haze now goes down to 1 (clean air) in the physical one. Projects saved earlier open with the physical one (E5c).
- Parametric **primitives** in *Add ▸ Primitive* (header menu, the *Scene* panel's `+`, the command palette and the viewport's right click on empty space): *Box* (with bevel radius), *Plane*, *Disc*, *Cylinder*, *Pedestal* (bevelled cylinder), *Sphere*, *Cone*, *Torus*, *Capsule*, *Tube*, *Steps* and *Infinity sweep* (the floor that curves up into a wall). They are born with a studio's judgement: the *Box* and the *Pedestal* as a base under the product, 1.4 times its footprint with the product resting on top (a single undo entry); the plane and the disc under it; the infinity sweep with its wall behind; the rest on the floor, next to the product. Neutral *Studio white* material (U9).
- The **infinity sweep** is born facing the active camera and filling its whole frame with margin (the lens and the output format count), with the wall behind the product (and behind the setup's backlight and rear lights, which keep lighting) and a soft curve; *Fit to camera* redoes it after moving the camera (U9).
- **Primitive** section of the inspector: the dimensions in mm (width, depth, height, radii, bevel, segments, steps), live: changing one regenerates the part, a drag is one undo entry and the part does not come off the floor. *Convert to mesh* freezes the dimensions (also in the *Geometry ▸* menu) (U9).
- Primitives have CAD faces per logical face (the lid, the side, the bevel, each step), so the *Faces* level, per-face materials and *Separate by CAD faces* work with them; UVs in [0, 1] and correct normals (U9).
- **Scale** tool (`S`) in the view bar, next to *Move*: the *Move* gizmo with only its scale handles (a cube per axis and the central point for all three), around the pivot, in local or global axes, 10 % increments with `Shift`; a drag is one undo entry (U9).
- **Right click ▸ Scale…** on a part in the viewport or the tree: an inline panel with *Uniform* (%), *Per axis* (X, Y, Z in %) and *Custom* (mm of width, depth and height with the proportion locked), *Apply* and *Reset scale*; it acts on the selection at the current level, around its pivot (U9).
- Lights, *Create studio*, the part size and the Doctor look at the product and not at the set dressing: an infinity sweep six times larger does not move the lights or change the scale (U9).

### Project

- A project saves primitives as dimensions in an optional field of the node, not as a mesh, and generates them again on opening; it is saved, opened and saved again in the same bytes. The schema stays at 2 and earlier projects open the same (U9).

### AI post-processing

- On desktop the render window's *AI post-processing* switch **now works** and stops saying *coming soon*; so does *Settings ▸ AI post-processing*. On the web it still says it (X3c).
- **The desktop pipeline, end to end**: a final render with *AI post-processing* on is done by the launcher without the pixels going to the page and back: tiles, stable-diffusion.cpp with the active model (loaded once, also between previews), the deterministic guard and retries with less intervention if a protection does not pass. The history keeps both images and the guard's report (X3c).
- The AI image is written from the render's linear light, with its exposure and its curve: a 16-bit PNG or an EXR remain so, and with Intervention 0 it is the same file as the engine's, byte for byte. With Intervention 0 the runtime is not even started (X3c).
- The queue shows where the AI is: *AI · loading the model*, *AI · tile 2 of 4*, *· attempt 2*, *AI · checking*. Stopping or pausing at that moment keeps the engine image in the history (X3c).
- The render window's preview uses the same pipeline on desktop, with the Fast mode frame (X3c).
- The studio floor counts as a surface the AI can relight (its contact shadows and bounced light), with its own colour check; before, a floor seen before any part was treated as background. The preview passes draw it the same as the engine (X3c).
- The prompt comes from the scene's materials, lights and style, with the fixed negative; the guard receives the table of materials with their names (X3c).
- On Windows, if the runtime lacks the Microsoft Visual C++ 2015–2022 environment, *Settings ▸ AI post-processing ▸ Runtime* says so and offers *Install Microsoft Visual C++ runtime…* (Microsoft's official page) and *Check again* (X3c).
- *About* lists stable-diffusion.cpp and ggml with their MIT licences (X3c).
- The results viewer gives the guard's report its own line, full width under the title and buttons, instead of squeezing it into a narrow column next to the title; the buttons go below the title when they do not fit beside it, and *Close* stays in the corner (X3c).
- A post-processing nobody asks about (its window was closed) stops by itself after two minutes, and switching the switch off frees the model from memory (X3c).

### Fixes

- *Focus with a click* focuses exactly on the clicked point: it measured the distance in a straight line and the engine focuses a plane perpendicular to the view, so any point off-centre ended up behind the focus plane (reported).
- The camera note no longer says depth of field is *coming soon*: it shows in *Full* and in the render; *Fast* does not draw it.
- Tests only, no effect on the application: the viewer's “unread answers” test, which failed from time to time with the machine heavily loaded, now waits on conditions and not on times (P3a).

### Known limitations

- **The first real AI image on a graphics card has not been tested.** There is no GPU here: the pipeline was tested end to end with a fake runtime and just once with real SD 1.5 on CPU (a 256 × 192 example, 53 s). Timings with Z-Image, the editing models (FLUX.2 klein and Qwen-Image-Edit, which go as *img2img* plus a reference image) and the guard's tolerances are provisional until phase X1 part B (X3c).
- Only SD 1.5 carries ControlNet (depth); with the other models, and with edges in all of them, the protection of shapes is given by the guard (X3c).
- **On Windows the runtime needs the Microsoft Visual C++ 2015–2022 (x64) environment**, which does not ship with Repackshot or the installer. *Settings ▸ AI post-processing ▸ Runtime* says so and its button opens Microsoft's download page (X3c). On Linux glibc 2.38 or later is needed (X3b).
- **The web version still has no AI** (phase X3d): there the switch says *coming soon*. Animations do not go through the AI either (X4).
- With an EXR job, the history keeps the AI image as EXR and the viewer does not compare *Render | AI*, because browsers do not show EXR. If a job is paused during the AI, *Resume* leaves a second result of the same job (X3c).
- **Physical sky with a low sun.** With the sun at 20° or more the error against our simulator is 1 to 8 %; at 10° it rises to 5–15 % and below 3° to 9–17 %, and it shows: at dawn, an azimuthal pattern of ±20 %, and in the golden hour with haze a glow 20 % darker next to the sun. It is the limit of the functional form. The ground albedo is fixed (0.2) and the sun is a 5772 K black body. Earlier projects open with the physical sky and may change in appearance: *Classic* returns the previous one (E5c).
- **Primitives.** Moving the camera does not refit the infinity sweep (*Fit to camera* redoes it); changing a base's dimensions does not raise the product again; *Flip normals*, *Smoothing* and *Separate* turn the primitive into a mesh; a part scaled with *Scale* still shows its unscaled dimensions in the *Primitive* section; and versions earlier than this one do not see the primitives of a new project (U9).
- Lights, *Create studio* and the Doctor look at the product and not at the set dressing (the parts that are not primitives); *Frame all* still frames everything (U9).
- Those of v0.1.2 and v0.1.3 remain, above all that **none of the new desktop features has been tested on a real Windows machine**.

## v0.1.3 — 2026-10-13

Preview release that fixes the detection of graphics cards on Windows,
found when testing v0.1.2. Everything else is as in v0.1.2.

### Desktop

- On Windows, graphics cards are finally visible: v0.1.2 found none on any machine (only the CPU), because `reg` exits with an error on reaching a protected registry subkey and the launcher threw away its whole answer. Now it asks DXGI, with the exact video memory, and also the registry (key by key), `Win32_VideoController` and `wmic`; the launcher's log (`logs/repackshot.log`, `hardware:` lines) says what each one answered, and if none can answer *Settings* says that the cards could not be read instead of saying there are none (P3e).
- *Settings ▸ AI post-processing ▸ This computer*, the *GPU* row, the Vulkan or CPU choice of the AI engine and the installer's model step depend on that detection; the installer reads the same `--hardware` and now sees the cards (P3e).
- System programs (`reg.exe`, `powershell.exe`, `WMIC.exe`) are launched by their absolute path in `System32` (P3e).

### Engine

- Internal, no visible changes: exact engine passes for AI post-processing (albedo, normal, depth, part ID, material ID and the lens's circle of confusion). Requesting them does not change a pixel of the image. On desktop, the launcher keeps those of the last four final renders. Nothing uses them yet: the AI pipeline will consume them (X2).

### Fixes

- A test of the card parser fed it the text without `reg`'s exit code, and that is why the bug escaped: it was more permissive than reality. Now the test reads programs that print and exit with an error, like the real `reg` (P3e).
- An AI launcher test took for granted that the machine has no graphics card and failed on any that had one; now it asks for the CPU explicitly (P3e).

### Known limitations

- All those of v0.1.2 remain, including the main one: AI post-processing generates no image yet (X3c pipeline).
- Card detection is still untested on a real Windows machine beyond Wine. If it still fails, `logs/repackshot.log` says what each source answered.
- The installer's models page does not distinguish “could not be read” from “no card”.

## v0.1.2 — 2026-10-13

Preview release with the desktop fixes requested after testing
v0.1.0, plus half-done AI post-processing (the interface and the
runtime, not the pipeline) and several engine and interface improvements.

### Desktop

- Own window on Windows, drawn by Edge WebView2 (the one Windows 10 and 11 ship) and not by a browser tab. It uses the system title bar, dark with the dark theme, with the title *Repackshot — project* and the own icon (P3c).
- Closing the window (button, `Alt F4`, taskbar, system menu) asks with our own window *Save · Don’t save · Cancel* if there are unsaved changes; never Edge's prompt (P3c).
- Taskbar icon with its own identity (`Repackshot.App`), also in the installer's shortcuts, so that they group when pinned. The window remembers size, position and theme (P3c).
- If the loader or the WebView2 runtime is missing, Edge's app window opens as a fallback, and *Settings ▸ Desktop* says which of the two it is and why. `--window=webview2|browser` forces one (P3c).
- The header shows the logo with a downward arrow instead of the three bars (P3c).
- Nothing from the browser: no context menu, text-selection mini menu, offer to translate, `Ctrl F`, `Ctrl P`, `Ctrl R`, keyboard zoom or navigation; external links open in the system browser (P3b, P3c).
- Folder, open and save dialogs are the system's, opened by the launcher (PowerShell on Windows; `zenity` or `kdialog` on Linux) and appear in front of the window (P3b).
- Renders, projects, imports, exports and models are written by the launcher, only where the person chose in a dialog; the browser's downloads bubble does not appear (P3b).
- On desktop the page is only the interface: settings, library, results history, thumbnails and models live in the launcher's data folder and not in the browser's storage (P3e).
- The window's origin no longer changes at every start (stable port per data folder), so settings, library and history **survive a restart**; before, they were lost (P3e).
- *Settings ▸ Storage* measures the space used and the data folder with the launcher, and *Free up* goes through it (P3e).
- The list of graphics cards in *Settings* comes from the launcher, with the machine's real cards (P3e).
- No *Settings* row talks about the browser on desktop, and rows no longer overlap at any width or interface size (P3e).
- The desktop server no longer sends the files of `assets/` that carry no hash as “immutable”, so a regenerated resource does not look old forever (A6).

### Viewport and queue

- Full mode no longer stalls after a while of changes. Cause: the viewport held the six connections the browser opens to the launcher and requests waited endlessly (P3a).
- Never again a silent “0 samples”: a watchdog restarts the viewport if it stops and the meter says why (P3a).
- The viewport stays alive while rendering, sharing the machine (*Full · sharing with Render*). *Settings ▸ Render engine ▸ While a render runs* chooses between keeping it alive or pausing it to render faster (P3a).
- The queue pauses and resumes: the button says *Pause* while it runs, *Resume* after a pause and *Start queue* otherwise. *Pause* frees the engine and *Resume* carries on where it was (P3a).

### Interface

- Dragging a material (a thumbnail from the catalogue or from *Mine*, or the sphere of the selection's material) onto a part in the viewport or a tree row assigns it, with ghost, highlight and `Esc` to cancel; a single undo entry. In the viewport it reaches what a click would select at the current level (part, assembly, model or face). `Alt` on drop gives it an own copy. If the target carries different materials, it still asks inline (U7).
- Box selection with *Select* and *Move*: `Ctrl/⌘` + drag replaces the selection, with `Shift` it adds and with `Alt` it removes. From left to right it is a window (what stays entirely inside, continuous outline) and from right to left a crossing (what it touches, dashed outline), at *Model*, *Group*, *Part* or *Faces* level; the *X-ray* button also picks hidden faces. With the mouse schemes that leave the left button free, a plain drag draws the box. Without `Ctrl/⌘`, the left button still orbits; `Ctrl/⌘` + drag no longer pans with those tools (U7).
- At *Faces* level, a click picks the whole face (the CAD face in STEP and IGES; in other meshes, the surface that continues). `Shift` click adds a single triangle, `Ctrl/⌘` click toggles the face in or out and `Alt` click removes it (M1).
- *Separate by CAD faces* stops being *coming soon*: it is in the part menu and splits a STEP or IGES part into one per CAD face, each with its colour (M1).
- Clicks in the viewport combine with the selection that was there: `Shift` adds, `Ctrl/⌘` toggles, `Alt` removes (U7).
- Settings ▸ Preferences ▸ Viewport and navigation ▸ Mouse and the *Select* tooltip explain how the box is drawn, in Spanish and English (U7).

### Engine and environment

- Real glass: transmission with IOR and roughness, colour absorption inside the solid (*Absorption distance*), thin walls and cutouts by opacity (E5).
- Clear coat over any material, anisotropy and emitters that light the scene (E5).
- New environment: procedural *Sky* with the setup's sun, *Plane*, and *HDRI file* with own `.hdr` and `.exr` readers, with rotation and intensity and importance sampling (E5).
- *Background image* (fill, fit, stretch), saved inside the project (E5).

### AI post-processing (half done)

- Guard engine: a Rust library and its wasm version that, from the render's passes, check that the AI does not move edges, change the materials' colours or smudge what is in focus, and limit or reject whatever goes over (X3a).
- Download and installation of the runtime (stable-diffusion.cpp, Vulkan and CPU builds for Windows and Linux) from *Settings ▸ AI post-processing ▸ Runtime*, with progress, pause, resume and `sha256` check, and *Run on* (Automatic, Vulkan or CPU) (X3b).
- The launcher knows how to start the runtime as a helper process with progress, cancellation and time limit, and stops it on closing (X3b).
- The render window debuts the **AI post-processing** section (folded and off): a switch with the model in use or the reason it cannot, six controls from 0 to 100 with their sentence (*Intervention*, *Light*, *Bounces*, *Wear and micro-detail*, *Style*, *Style strength*), the protections as fixed chips with a padlock, *Another variation* and a Fast mode preview with a before-and-after divider that updates on releasing a control and states the measured time. Until the real pipeline arrives (X3c) the switch says *coming soon*; with `?ai=synthetic` a synthetic service runs, with no model (X4).
- A result with AI keeps both images and the guard's report: the viewer opens them with the divider (*Render | AI*) and a line *Checked: geometry ✓ · materials ✓ (max ΔE 1.8) · resolution ✓ · focus ✓*, and the queue and history show both thumbnails; on desktop the AI image is one more file of the result (`<id>.ai.<ext>`) (X4).

### Studio resources

- Data prepared for the studio tools to come: 16 lens prescriptions, 20 bokeh types, 45 diaphragm masks, 12 gobos and 14 camera moves, all generated by code in the repository. No interface yet (A6).

### Fixes

- The inspector was not rebuilt when picking the first face of a part (M1).
- Assigning a material the target already carried created an empty undo entry (U7).
- The slider did not follow the value on undo while it had focus: the field changed and the knob stayed where it was (X4).
- A view of the engine that the launcher forgot or rejected was not requested again, and the animation loop stopped forever on any exception (P3a).
- A render job that panicked never finished and blocked the next; now it ends as failed (P3a).
- An AI server left by an earlier start stopped badly if the data folder is behind a symbolic link (X3b).
- When reopening on Windows with the remembered port still in `TIME_WAIT`, another one is taken once instead of failing (P3e).
- CI and test-only fixes, with no effect on the application (CI, X3b, P3e): the Rust toolchain pinned to 1.97.0; the AI engine's test catalogue enters through the server options and not through a file that only the debug build read; the orphan-server test waited badly for the process to start (a race with `vfork`); and the engine's parity test had a race when returning the last frame.

### Known limitations

- **AI post-processing generates no image yet.** The interface is in the render window, but the switch says *coming soon*: the real pipeline is phase X3c. The models and the runtime (stable-diffusion.cpp) can be downloaded and installed, and nothing more.
- The Windows builds of the runtime need the **Visual C++ 2015–2022 (x64)** environment; they do not bring it and the installer does not install it yet. If it is missing, *Settings* says so. The Linux ones need glibc 2.38 or later. Downloading uses the system's `curl` (Windows 10 1803 or later); without it, *Install from a file…*.
- The update check reads GitHub's public releases: while the repository is private it will say it finds no published versions.
- **None of the new desktop features has been tested on a real Windows machine** (only under Wine and with Chromium on Linux): the WebView2 window and its closing; dialogs appearing in front of the window; the Edge mini menu disappearing entirely; taskbar grouping and the shortcuts' identifier (Wine does not let it be read); Edge found through *App Paths*; video memory with real drivers; the installer clicked by hand; Vulkan with a real card; settings that survive a restart; Full mode for a long while; and SmartScreen, because the `.exe` is not signed.
- On Windows, `repackshot --version` is only seen with the output redirected (graphical subsystem).
- On Linux the window is still Chromium's in app mode, with P3b's hardening; the own window arrives with P3d.
- The sky is Preetham's; the own physical sky is phase E5c. In *Fast* the background image is painted as is, and in *Full* and in the render it goes through the exposure and the tone curve. Very rough glass loses some energy and solid glass gives noisy caustics with small emitters. `.exr` files with PIZ, PXR24, B44 or DWA compression, tiled or deep, are rejected.
- At *Faces* level: the counter says *faces* but counts triangles; the box picks the faces of a single part; the catalogue only appears with a face selected; and a flat face next to a very soft fillet may follow the fillet in meshes that are not STEP or IGES (M1, U7).
- Those of v0.1.0 remain: no video encoding (animations come out as frame sequences), STEP and IGES assume Z up and there is no macOS version.

## v0.1.1 — 2026-10-13

### Settings

- **Updates**, a new section above *About*: *Check for updates*
  with the result in its row, *Check at start-up*
  (on by default) and *Last check*. On start it checks
  in the background and notifies in the status bar, with *Download* (the
  package for your platform), *Release notes* and *Later*.

### Known limitations

- The check reads the public GitHub releases of
  `Grohle-developer/Repackshot`; while the repository is private
  it will say it finds no published versions.
- Those of v0.1.0 remain; the desktop fixes that were requested (live
  viewport during the render, a queue that pauses, own window without browser
  notices, native dialogs, dragging materials) arrive in the
  next one.

## v0.1.0 — 2026-10-13

First release. It opens in standard mode, with a studio already set up.

### Interface

- Three columns and a button: scene, image and inspector; **Render…** opens the render window (U1).
- Light and dark themes, in black and white; Spanish and English, switchable on the fly (U1).
- Preview viewport with three.js; selection on four levels; guide with arrows (U1).
- Undo and redo across the whole state, with labels in both languages (U1).
- Move tool with gizmo, pivots, rest and centre, with a single undo per gesture (U3).
- Duplicate, link, group, linear and circular patterns, and material and geometry operations (U3).
- Full context menu and keyboard shortcuts (U3).
- Own library of materials, light setups, product types and studios, with thumbnails, export and import in JSON (U4).

### Engine

- Render engine in Rust with no dependencies (`rt-core`, `rt-cli`, `rt-wasm`), with the RSB scene format and an own PNG (E1).
- 4- or 8-way BVH with SAH and SIMD traversal (scalar, SSE2, AVX2 and simd128), with bit-for-bit equal results (E2).
- Path tracer with Owen-scrambled Sobol sampling, physical BSDF, area lights and sun with NEE and MIS (E3).
- Studio dome, floor and shadow catcher, colour or transparent background, and linear, ACES, filmic, AgX and standard tone curves (E3).
- The engine runs in the browser with a worker pool and `rt.wasm`, with the same image as the command line (E4).
- *Fast* (preview) and *Full* (tracer) modes in the viewport, with a switch in the header (E4).
- Fix for the power of panel lights: their flux follows Cycles' convention (π/4 × power × size²); before they gave π times less light (a fix after E4).

### Import

- OBJ, STL (ASCII and binary), glTF and GLB, with welding, angle-based normals and sharp edges (I1, U1).
- STEP (AP203, AP214 and AP242) and IGES, with CAD faces, assemblies, colours and adjustable tessellation quality (I2).
- FBX, 3DM, 3MF, PLY, DAE and USD (I3).
- Import sheet with detected units and axis; it applies the units before adding the model (I3).
- The Doctor offers ×1000 and ÷1000 when the file declares its units (I1).
- Dropping a model onto the empty state imports it, rests it and frames it (U1).

### Render and queue

- Render window with *Image* and *Animation*; output in 8- or 16-bit PNG, JPEG and linear EXR (U5).
- Name template, folder, size in pixels or in print, with dpi written into the PNG and JPEG (U5).
- *Finish by* samples, by time or by whichever comes first (U5).
- Animations as frame sequences; video stays *coming soon* (U5).
- Undoable queue, with reorder, edit, duplicate, pause and viewing the finished ones (U5).
- Results viewer with zoom, data, divider comparison and history in IndexedDB (U5).
- *Render* always uses the tracer, also in the browser (E4).

### Project

- Save and open `.repack.json` with the meshes inside; it does not depend on external paths (U2).
- File remembered with File System Access: `Ctrl/⌘ S` saves to it and `Ctrl/⌘ ⇧ S` asks where (U2).
- Unsaved changes: inline question and a notice on closing the tab (U2).
- Opening validates the file before touching anything; dropping a project on the window opens it (U2).

### Settings and AI models

- Settings window with search, about 57 settings and the Application, Render and System groups (U6).
- Accessibility: interface and text size, high contrast, reduce motion and announcements for screen readers (U6).
- AI model manager: chunked downloads that resume and `sha256` verification (U6).
- Catalogue of seven models, with files pinned to a commit, sizes and `sha256` checked, and licences cited in `ai-licences.md` (X1, part A).
- Model recommendation according to the machine; import with a manifest that rejects pickle files (U6).

### Desktop

- Own `repackshot` launcher in Rust, with the standard library only: it opens the interface in an Edge or Chromium window with its own profile (P2).
- Local server on `127.0.0.1` only, with a per-start token and `Host` and `Origin` checks (P2).
- Native engine with all the machine's threads, with the same result as the browser (P2).
- Windows portable (zip), Linux portable (tar.gz with a static binary) and Windows installer (NSIS, per user and without administrator) (P2).
- The installer lets you choose which AI models the application will download at start-up (P2).
- Own data folder, or `data/` next to the program in portable mode (P2).
- Black-and-white application icon, third-party notices included, and `SHA256SUMS.txt` with the packages' sums (P2).
- Fix: an empty project now renders in the native engine; before, the launcher asked for meshes that did not exist (a bug found in P2).

### Known limitations

- There is no AI post-processing yet. Models can be downloaded and left ready.
- There is no video encoding; animations come out as frame sequences.
- The Windows version has been tested under Wine, not on a real Windows machine, and is not signed: SmartScreen will warn when running it.
- In STEP and IGES the vertical axis is assumed to be Z, because the format does not declare it.
- There is no macOS version.

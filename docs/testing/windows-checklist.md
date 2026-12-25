# Windows test checklist

A manual test plan for Repackshot on a real Windows machine (Windows 10 or 11, x64), for anyone who wants to try a release and report what they find. It is grouped by version, newest first, and the points are numbered globally (1 to 331) so a report can cite them. The checklist of each version covers what is new in it; earlier checklists still apply in full.

Tick the points as you go. When reporting an issue, state the version and the number of the point that failed, and attach what the point says to record: the exact message, the `<data>\logs\` folder, screenshots, timings or the files involved. The logs are in `<data>\logs\` (in the portable build, `data\logs\` next to the program; installed, `%LOCALAPPDATA%\Repackshot\logs\`), and *Settings ▸ Desktop ▸ Logs* opens the folder.

## Unreleased

Nothing yet: the next points start at 332.

## v0.2.16

325. [ ] **The graphics card uses the window too.** Set up the room of point 320 (*Add ▸ Example room*, scene type *Interior*, every light and the floor lamp deleted, the environment's *Strength* at 1, the window's *Lets light in* on). In *Render settings* choose a fixed 64 samples and no denoise, and render a view of the room from inside, away from the window, once with *Render with ▸ GPU* and once with *Render with ▸ CPU*: the two pictures must be equally bright and **equally smooth** (before this version the GPU one was as grainy as the CPU's with the switch off). Switch *Lets light in* off and render with the GPU again: the same brightness, clearly grainier; *Ctrl+Z* puts it back. Record: the GPU and CPU renders at 64 samples side by side, and the graphics card's name (*Settings ▸ Engine*).

326. [ ] **The card stays.** With the native engine and *Render with ▸ GPU*, open the example, press *Full* and wait until the meter names your card. (a) Press *Win + Ctrl + Shift + B* (Windows restarts the graphics driver: the screen goes black for a moment): the view must go on, and the meter must name the card again within about fifteen seconds, without touching anything. (b) Start a render of 4000 samples and press the same keys halfway: the render must finish, and in *Results* its data must name your card, not *CPU*. (c) Hide every part, choose a transparent background and render: an empty image, with the card's name; show the parts again and the view must still be the card's. Record: the meter's text if it does not come back, and `repackshot.log`.

327. [ ] **It is said who rendered.** Render the example once with *Render with ▸ GPU* and once with *CPU*, and open each in *Results*: the first names the card, the second *CPU*. Then choose *Automatic*, turn on the *Section view* of the example and render it with *Caustics ▸ On*: the result must say that the CPU made it and name the reason. Record: a reason that is blank or that you do not understand.

328. [ ] **A scatter on the graphics card.** With *Render with ▸ GPU*, add a *Cylinder* and a *Plane*, make the cylinder small (radius 4, height 6 mm) and, in the plane's *Scatter*, choose it as the source with the *Pebbles* preset. Press *Full*: the meter must name your card, and the copies must show their rounded rims (a thin line of light on the edges). Render it: the result names the card. Record: a meter that says CPU, or a copy with a black or a broken edge.

329. [ ] **Motion blur on the graphics card.** Open the example, add a turn to the bottle in *Animation*, give the camera a *Shutter angle* of 180° and move the playhead to the middle of the turn. With *Render with ▸ GPU* and *Full*, the meter must name your card and the bottle must be blurred along its turn, with its label turning with it. Choose *CPU*: the same picture. Record: a label that stays still or slides over the bottle.

330. [ ] **The graphics card denoises.** With *Render with ▸ GPU*, open the example and press *Full*, with *Denoise* on *Both* in the *Advanced* part of the render settings: the picture must be clean from the first seconds, the meter must name your card and say *Denoised*, and in the Task Manager the program must use little CPU while the samples climb. When it has finished, turn *Denoise* off and on again: the grain must come back and go at once, and the samples must not start over. Render it: the result is clean and names the card. Record: grain that stays with the meter saying *Denoised*, or a picture that turns brighter or darker as it is denoised.

331. [ ] **The passes behind smoke and rain.** With *Render with ▸ GPU*, add smoke in front of the example, or drops on the camera's *Front glass*, and render with the *Part ID* and *Normals* passes: seen in *Results*, both must be clean shapes, without loose pixels of another colour. Record: scattered pixels in either.

## v0.2.15

323. [ ] **Full on the graphics card, with the native engine.** In *Settings ▸ Render engine* choose *Engine ▸ Native* and *Render with ▸ GPU*, close Repackshot and open it again. Open the example and press *Full*: a picture must appear within a few seconds, from the CPU, with the note *The graphics card is getting ready for this scene (first time only)* in the meter; then, without touching anything, the meter must name your card and the samples must climb quickly. Give the *Body* a glass, then a wood: each may show that note again for some seconds, and never an empty view. Close and open again with the same project: the card must draw almost at once. Record: the seconds until the card's name appears the first time and the second, and your card's model.

324. [ ] **The card comes back.** With the example in *Full* on the card, put the computer to sleep and wake it: the view must go on (from the CPU at most for a moment) and the meter must name the card again within a few seconds. Record: what the meter says if it does not.

## v0.2.14

318. [ ] **The interface never zooms as a page.** On the Android tablet (the app, and the web version in Chrome), pinch with two fingers on the header, the side panels and the dock, and double-tap on a panel: nothing may scale, and the panels must still scroll by finger. Pinch on the 3D viewport: the camera must zoom, the interface must not. In the desktop window (and in a browser tab) hold Ctrl and turn the wheel on a panel, press Ctrl + `+`, Ctrl + `-` and Ctrl + `0`, and pinch on the trackpad over a panel: nothing may scale. Ctrl + wheel or a trackpad pinch over the viewport must still zoom the camera.

319. [ ] **Glass and caustics: the graphics card is at least as clean as the CPU in the same time.** Open the example, give the *Body* the *Clear glass* (or *Perfume crystal*) material and add a small light: *Add light ▸ Spot* aimed at the bottle (leave its size small). In *Render settings*, set *Caustics* to *On* (and check that *Automatic* also turns them on now with only the spot as a small light: the meter must say *Caustics · 16 384 photons per sample*). Open *Render*, stop it by *Time* at 30 s, and render twice, once with *Render with ▸ GPU* and once with *Render with ▸ CPU*, with *Denoise* off for both. Compare the two pictures at 100 %: the bright focus behind the bottle and its shadow must look the same in both (the same brightness, no missing light), and the GPU one must be **at least as clean** (less or equally grainy on the floor around the focus and inside the glass) as the CPU one; the GPU render's sample count must be higher. Then switch the spot for *Add light ▸ Point* with *Size* 0: the focus of light under the glass must be there on both (before this version a point light threw no caustic at all), and match. Record: the two 30 s pictures side by side with their sample counts, the graphics card's name (*Settings ▸ Engine*), and whether anything looked brighter or darker on one of them.

320. [ ] **A room lit by its window is less noisy.** In a new project choose *Add ▸ Example room*, set the scene type to *Interior*, delete every light in *Lights* (the sun and the fill panels) and set the environment's *Strength* to 1, then delete the floor lamp: the room is lit by the sky through its window only. In *Render settings* choose *Render with ▸ CPU*, a fixed 64 samples, no denoise, and render a view of the room from inside, away from the window. Then select the room, find the window in the Room section and switch *Lets light in* off, and render the same view again. With the switch **on** the walls and the floor must be clearly smoother, and the two pictures must be equally bright; with it off, grainy. Switch it on again with *Ctrl+Z*. Render the same view with *Render with ▸ GPU*: it must be as bright as the CPU's, with the grain of the switch-off picture (the card does not use the window yet). Open a project saved with an earlier version that has no room: its renders must look as they did. Record: the two CPU renders side by side and the time of each.

322. [ ] **Path guiding: Automatic renders as Off; On guides and looks the same.** In a new project choose *Add ▸ Example room* and set the scene type to *Interior*. Open *Render*, *Advanced*: *Path guiding* must show *Automatic* pressed with the note that for now it renders without guiding and *On* turns guiding on. Choose *Render with ▸ CPU*, a fixed 128 samples, no denoise, and render. Set *Path guiding* to *Off* and render the same view: the two renders must be the same picture, grain included (*Automatic* renders as *Off*), in about the same time. Then set it to *On* (one *Ctrl+Z* must bring back the previous choice; set *On* again; its note must say the render first learns where the light comes from) and render the same view: it must be equally bright with the same colours, only its grain may differ, with a short pause at the start while it learns; note its time. Set the scene type back to *Product*: *Automatic* must keep the same note. Open a project saved with an earlier version: *Path guiding* must be *Off*. Record: the *Off* and *On* renders side by side with their times.

## v0.2.13

312. [ ] **Glass bounces: a lens stack stays lit.** Open the example, add a *Glass lens element* stack (or any six glass discs one behind another inside a black tube, with a bright panel behind them) and look through it in *Full*. In *Render settings ▸ Quality ▸ Advanced*, *Count glass apart* must be on in a new project, with *Glass and mirror bounces* on *Auto (48)* in *Preview*, 24 in *Draft* and 64 in *Final*, and *Diffuse bounces* in place of *Max bounces*: the inside of the stack must be lit, with its reflections of the lights in each element. Switch *Count glass apart* off: the same stack must go dark inside, the note must say why, and *Max bounces* must come back; one *Ctrl+Z* must put it on again. Set *Indirect clamp* to 2 with it on: the highlights inside the lens must not change; with it off they must dim. Open a project saved with an older version (any file from before this one): *Count glass apart* must be **off** and its renders must look as they did. Render the same stack with *Render with ▸ GPU* and *CPU*: the two must match to the eye. Record: a screenshot of the stack with it on and off, the *Engine* line in *Settings* (the *glass depth* feature must be listed with the native engine), and the time of each.

313. [ ] **A label seen through glass stays sharp after the denoise.** Make a new project (the setting is on in it), open the example bottle (or any glass part with something behind it: a label on the wall behind a glass pane works too) and open *Render*. In *Advanced ▸ Denoise* find *Guide through glass*: it must be on in a new project, and it must be off in a project saved with an earlier version when you open it. Set *Denoise* to *Both*, *Strength* to 100 %, choose a *Preview* quality with few samples (say 16) and render the part seen through the glass with the switch **on**; then render it again with the switch **off**. With it on, the label, the bars or the inner edges seen through the glass must be as crisp as the same detail outside the glass, only dimmer; with it off, they must be blurrier. Neither image may show new smears, halos or black edges at the outline of the glass, and where nothing but the studio lies behind the glass the two images must look alike. Do the same in the *Full* viewport (the denoise switch in the viewport's bar): the glass in front of the label must stay readable while the picture accumulates. Turn the switch off and on again: the picture must start over each time, and *Ctrl+Z* must undo the change in the settings. Do it in Spanish: the row reads *Guiar a través del vidrio*. Record: the two renders side by side and the version.

314. [ ] **Add a lens from a prescription.** In an empty project choose *Add ▸ Lens ▸ Lens (from a prescription)…*. A window must open with a list of lenses (the double Gauss and the retrofocus among them; no mirror lens and no anamorphic adapter), *Scale by* (focal length or the front element's diameter) with a size in millimetres, switches for coated elements, inked edges, the iris (with its blades, 5 to 12, and an f-number), baffles and the outer tube, and a line under them that says how many elements the lens has, how many are cemented and how long it is. Pick *Double-Gauss normal*, 50 mm, and press *Add lens*: the window closes and a group *Double-Gauss normal 50 mm* appears, lying on the floor with its front towards the front of the picture, with three groups inside (*Elements*, *Barrel* and *Iris*). In the Scene panel the elements must be named front to back (*L1 (front element)*, *L2 (doublet front)*, *L3 (doublet rear)*, *L4 (doublet front)*, *L5 (doublet rear)*, *L6 (rear element)*), the tube and two baffles under *Barrel* and nine blades under *Iris*. Look into the lens in the viewport: round glass in rings, a dark tube behind it. Render it with *Standard* quality under a long strip light and a small light near the camera: the strip must show in the front glass as a curved band with more curved edges behind it (reflections at several depths), the small light as a round dot, and in the middle a bright many-sided opening (the iris) with the glass of the whole lens in front of it; the edge of each glass must be black, with no bright ring around the elements. Select *L3 (doublet rear)* and open its material: *Priority* must read 2 and its refraction index 1.699; *L1* must have no priority. Add the lens again with *Coated elements* on: the glass reflections must be tinted magenta and green instead of white. Press *Ctrl+Z*: the whole lens goes away in one step; *Ctrl+Y* brings it back. Save the project, close it and open it again: the lens must be as it was, with the same names. Do it in Spanish: *L2 (frente del doblete)*, *Montura*, *Tubo*, *Diafragma*, *Lámina 1*. Record: a screenshot of the window and of the render, and the time the lens takes to appear.

315. [ ] **The brush paints as you drag, and keeps up.** Open the example, select the bottle's *Body* and press `B` (*Make UVs for painting* if asked), then *Effect ▸ Dust*. Drag slowly across the body, then fast, then in circles: the dust must show under the pointer in the same frame, with no pause after each stroke, no moment when the whole body goes pale or dark, and no stroke that is missing until the next one. Add *Effect ▸ Rust* and do it again: each layer shows its own colour. Release: one *Ctrl+Z* takes the whole stroke away, and *Ctrl+Shift+Z* brings it back. Set the radius to 27 px: a stroke is a band about that wide on the part, whatever the zoom; zoom in and the band is the same width on screen. Drag the *Opacity* slider of the layer down to 6 %: the panel must say the layer is at 6 % and that what you paint will hardly show; put it back to 100 % and the strokes show in full. Hide the layer with *Shown*: the paint disappears from the view and comes back with it. In *Full*, and in a render, the strokes must be where they were painted (the relief of snow, mud and rust shows there, not in *Fast*, which says so in the panel). On the Android tablet: paint for a minute, in strokes of every length, with a finger and with a pen; the picture must not stutter, the stroke must keep up with the finger within a frame or two, and the tablet must not slow down or close the page after many strokes. Swipe up and down over the panel's sliders: the panel scrolls and no slider moves; drag a slider sideways and it moves. Record: how long a long stroke takes to catch up with the pen, the number of strokes before anything stutters, and a screenshot.

316. [ ] **The brush follows the surface.** Open the example, select the bottle's *Body*, press `B`, add *Effect ▸ Dust*. Move the pointer over the body: a ring must lie on it, with a smaller ring inside, turned by the surface: a circle where the body faces you, a narrower ellipse near the edge of the silhouette, and it must go with the pointer without lagging or jumping from facet to facet. Over the label, the cap or the background there must be no ring. Drag a stroke across the shoulder and round to the side: its width on the part must stay the same from the middle to the edge (no stretching where the surface turns away), and it must match the ring. Raise the radius with `]` and lower it with `[`: the ring and the stroke change together; zoom the camera in and out: the ring keeps its size on the screen. Paint with a large brush near the thin top of the body or a flat part with a back wall: the far side must stay clean. In the brush panel, under *Symmetry*, set *Brush orientation* to *Screen*: the ring on the part goes and a circle on the screen takes its place, and strokes are balls, as in v0.2.12. Leave the brush (*Done*), open it again, close and open Repackshot: *Screen* is still chosen, and so in *Settings ▸ Preferences ▸ Viewport and navigation ▸ Brush orientation*; set it back to *Follow the surface* there. Do it in Spanish (*Seguir la superficie*, *Pantalla*). On the Android tablet: the ring is not shown under a finger; the stroke follows the surface as with the mouse. Record: a screenshot of the ring at the middle and at the edge of the body, and any stroke that is not as wide as its ring.

317. [ ] **The paint layers are in the scene tree.** Open the example, select the bottle's *Body*, press `B` and paint a *Dust* stroke, then *Effect ▸ Rust* and a *Rust* stroke, and press *Done*. In the *Parts* tab, under *Body*, two rows must stand indented: *Rust* first and *Dust* below it, each with a brush icon, *Paint effect* in small text and an eye on the right (always visible, also without hovering); *Body* must have a twisty that folds and unfolds them. Press the *Dust* eye: its row dims, the eye is crossed out, the dust goes from the bottle in *Fast* and in a render, and the history reads *Hide a paint layer of Body*; *Ctrl+Z* brings it back. Click the *Dust* row: the brush opens on it (*Layer: Dust* in its panel) and the row is marked; click *Rust*: the brush goes to it. Double click *Rust*, type *Rust patch* and press `Enter`: the row, the brush's *Layer* list and the history (*Rename a paint layer of Body*) show it; with an empty name it goes back to *Rust*. Right click a row: *Paint on this layer*, *Rename*, *Hide*, *Move up*, *Move down* and *Delete layer* (the first or last of them greyed where it cannot go); *Move down* on *Rust* puts it under *Dust* in the tree and *Dust* draws over it in the view; *Delete layer* takes it away and *Ctrl+Z* brings it back with its paint. Hide both layers, save the project, open it again: the layers are in the tree, hidden, with their paint; show them and the paint is there. On the Android tablet: the eye and the rows are easy to hit with a finger. Do it in Spanish (*Efecto de pintura*, *Subir*, *Bajar*, *Borrar capa*). Record: a screenshot of the tree with one layer hidden.

## v0.2.12

300. [ ] **Thin-film coatings.** Select a part, *Materials ▸ Glass* and pick *Multicoated glass (magenta and green)*. In the inspector, *Coating* must read *Anti-reflective multicoat*, with *Thickness* 620 nm (and *Film index* greyed, with its note). Switch to *Full* (or render): a ball must reflect the lights in magenta-and-green tints (magenta looking at it straight, green towards the rim), much dimmer than plain glass, and still be transparent. Set *Coating* to *None*: the reflections turn white and bright. Try *Amber multicoated glass*, *Blue multicoated glass* and *IR-cut glass (cyan reflection)* too. In *Fast* the coating shows as a soft rainbow tint on the reflections (an approximation). Record: a screenshot of each in *Full* and the *Engine* line in *Settings* (the *thin film* feature must be listed with the native engine and the GPU).

301. [ ] **Optics and electronics materials.** Assign *Silicon sensor* to a flat part and render at an angle: a violet sheen with colour shifting across it (not black). Assign *Black flock* to the inside of a tube, *Black ceramic*, *Dead-front black acrylic*, *Satin gold*, *Oiled walnut* (it must read dark brown, not beige) and *LED flash* behind a *Frosted acrylic* window: each must look as its name says. In *Lighting*, *Product ▸ Macro, mount view* with a lens mount or a tube as the part: the inside must be lit. Record: a screenshot of each.

302. [ ] **The command line and the MCP server come with the installer and stay current.** With the **installed** build (the setup, not the zip): in a terminal, run `%LOCALAPPDATA%\Programs\Repackshot\repackshot-cli.cmd --version` (it needs Node.js 22) and `repackshot-cli.cmd info` on a project: both must work, and *Settings ▸ CLI and MCP* must show the paths (they used to be empty here). Register it (`claude mcp add repackshot -- node "%LOCALAPPDATA%\Programs\Repackshot\cli\repackshot-cli.mjs" mcp`), then install a **newer** setup over it (or update from *Settings ▸ Updates*): the same registration, with no change, must report the new version (`repackshot-cli.cmd --version`). Then run the command line of an **older portable** folder: (a portable of a build that has this feature, started while a newer Repackshot is installed) it must print one line on stderr, `forwarding to the installed <version> at <path>`, and then behave as the installed one (`--version` shows the new version); with `--no-forward` it must run itself and say where the newer one is, with *Settings ▸ Updates*; `repackshot-cli.cmd info --json > out.json` must leave `out.json` as clean JSON (the line is not in it), and `--no-update-check` (or `set REPACKSHOT_NO_UPDATE_CHECK=1`) must silence the line. Record: the line printed, `%LOCALAPPDATA%\Repackshot\install.json` and `cli-update-check.json`, and the version each command reported before and after the update.

303. [ ] **Direct and Orbit light placement.** Open the example, *Scene ▸ Lights ▸ Add light ▸ Rectangle*. In its inspector, next to *Place by reflection*, there must be *Direct* and *Orbit*. Press *Direct*: a hint over the viewport says to click the part; click the bottle's body: the light goes over that point and aims at it (its *Aim* line reads a point, not *the centre of the product*), and one *Ctrl+Z* puts it back. Click *Direct* again, then click the bottle's neck from a light placed far away so that the cap is in the way: a message must say that a part was in the way and the light is in front of it. Press *Orbit*: drag across the viewport with the left button; the light's *Azimuth* and *Elevation* change, its *Distance* does not, the camera does not move, and the whole drag is one *Ctrl+Z*. Click the bottle's body while in *Orbit* (the hint changes to the picked point) and drag again: the light goes around that point and stays aimed at it; click on empty space to go back to the product's centre; *Esc* ends the mode. On a touch screen (the Android tablet or a touch laptop) do the same drag with a finger. Switch on *Keep exposure* (under *Casts shadows*), then change the light's *Distance* from 2 to 4: its *Power* must become about four times as large and the picture's brightness on the bottle stay the same; it must be absent for a *Sun*. Record anything that does not behave so, and the light's numbers.

304. [ ] **Fuzzy fabrics.** Select a part, *Materials ▸ Fabric* and pick *Velvet* (the woven one, next to the older *Velvet*), then *Flannel*, *Felt* and *Tennis-ball felt*. In the inspector the fabric must show *Fuzz*, *Fuzz length* and *Fuzz lean*. In *Fast* the status bar must say *Fuzz: sheen only · its fibres in Full and Render*, and the part shows the sheen, not the fibres. Switch to *Full* (or render) and look at the part from about 15 cm: a short, dense pile must show (velvet upright with a glow at the rim and a darker core head-on, flannel lying a little, felt fine; the tennis-ball felt longer and wilder), not long fur. Move away with the camera: the fibres must thin out and the look must change gradually, with no step, until at a few metres only the sheen is left; coming back must bring the same fibres back, not new ones. Set *Fuzz* to 0: the fabric must look as it did before this version. Select two parts with the same fabric and a very large one: the render must still start quickly. Undo and redo the changes. Record: the render time per sample with and without the fuzz at 15 cm and at 2 m, and a screenshot near and far.

305. [ ] **The shape of a light: profile, gobo, flags and reflectors.** Select a light, *Light ▸ Shape of the light*. On a panel (*Add light ▸ Rectangle*): raise *Feather* to 40 %, *Hot centre* to 60 %, set *Barn doors* to 50° and *Egg-crate grid* to 70°; in *Full* the light on the floor must lose its edges and fall away towards the rim of the beam, and *Undo* must take each edit back in one step. Pick a *Gobo* (*Window 2 × 3*): the pattern must fall on the floor or a backdrop, sharp from a small panel and softer from a big one (*Depth in front* and *Pattern softness* change it), and *Pattern turn* must turn it. On a spot (*Add light ▸ Spot*) the same gobo with *Pattern width* equal to the cone: in *Fast* the pattern is drawn as a projected map and the status bar says *Light shapes: …* (an approximation); in *Full* and in a render it is the engine's. Choose *Import an image…* and a black and white PNG: the white parts light, the black ones do not, and after *Save* and *Open* the gobo is still there. Press *Flag* under *Flags and reflectors*: a black card must appear between the light and the product, selected, with *Visible to camera* off; in *Full* it casts the light's shadow and is not in the picture; *Undo* removes it in one step. Try *Negative fill*, *Bounce card* and *Silver reflector*: the last two send the light back and show in a glossy part's reflection. With *Render with ▸ GPU* the picture must match *CPU* to the eye. Record: a screenshot of each, the card's name from the meter, and in *Settings ▸ Engine* that the *light shapes* feature is listed with the native engine and the GPU.

306. [ ] **Pins on the environment.** Open the example, select nothing and open *Scene ▸ Environment*. *Pins* offers *Disc*, *Rectangle* and *Strip*. Add a strip: an unrolled picture of the environment appears with a numbered marker and the outline of the strip, and the pin's controls (*Azimuth*, *Elevation*, *Intensity*, *Colour temperature*, *Width*, *Height*, *Soft edge*) below it. In *Fast* the bottle shows a soft streak of the strip in its shoulder and in the floor; switch to *Full* (or render): the same streak, sharp, with no noise to speak of. Drag the marker across the unrolled picture: the pin follows, the streak moves on the bottle, and the whole drag is one *Ctrl+Z*; click the picture and press the arrow keys (a degree each, ten with *Shift*) with the marker selected. Add a small disc (*Radius* 2° to 4°) and raise its *Intensity* to 3: in *Full* it must show as a small hot reflection in the cap and the neck, and the picture must not be speckled with fireflies; put its *Soft edge* at 0 and then at 1 and see the edge go hard and soft. Press *Place highlight* on a pin, then click the middle of the bottle's body: the banner says to click, the pin goes to where the environment is reflected there, so the reflection of the pin in the body sits under your click; *Esc* cancels the mode, and *Ctrl+Z* puts the pin back. Turn the environment with *Rotation*: the pins turn with it, and so does the reflection. Put a pin out with its switch (it stays in the list and goes dark), remove one with the trash can, and add pins until the button says there is no room (16). Set *Environment ▸ Kind* to *HDRI* and to *Sky*: the pins stay. Save the project and open it again: the pins are the same. *Save the environment as a file…* (*.hdr*): open the file in an image viewer or load it back as an HDRI: the pins are in it. With *Settings ▸ Render engine ▸ Render with ▸ GPU* the graphics card must give the same picture as the CPU, only noisier or cleaner by the time.  Record: a screenshot of the editor, the *Full* render with a hot disc and a strip, and the engine's version line in *Settings*.

307. [ ] **Import from the command line.** In a terminal with Node.js 22, take a STEP assembly with named parts (or use `tests\fixtures\assembly.step` from the source) and run `repackshot-cli import assembly.step --json`. It must write `assembly.repack.json` beside it and print, for each part, its name (the product names of the file, for example `Body` and `Cap`), its triangle count and its bounding box in millimetres; a name that two parts share must appear once as is and once as `Name (2)`. Open the project in Repackshot: the parts' names in the Scene tree must be the same. Then `repackshot-cli render assembly.repack.json -o a.png --samples 8` must write the image. Try a GLB, an OBJ and a 3DM the same way, and `--units in` on a file in inches. Record the exact message of any failure; the installed build must find its STEP reader in the `app\vendor` folder with no setup.

308. [ ] **Finish by noise from the command line.** In a terminal, run `repackshot-cli render <a project with glass>.repack -o noise.png --samples 1024 --noise 1` (and the same with `--noise 5`). On stderr, after the engine's own lines, there must be a line `noise.png: finished by noise at 1 %: 16 to N samples per pixel in R rounds, ...` with N under 1024 when it says *every block under 1 % noise*, or *stopped at the cap of 1024 samples with the noise still over 1 % somewhere* when the scene needs more (a dark, glassy one often does). With `--noise 5` N must be lower than with `--noise 1`, and the image visibly grainier in the glass. Add `--json`: stdout must be only JSON with `images[0].samples.min` and `.max`, and `targetMet` true or false to match. Then run it without `--noise` on a project saved with *Finish by ▸ Noise* in the render window: it must render by noise too. Record the project, the line and the time.

309. [ ] **Where a part lands in the image.** In a terminal, with a project that has a flat part (a screen, a display, a card), run `repackshot-cli quads <project>.repack -o quads.json --screen-parts "<the part's name>" --visibility`. `quads.json` must list every part by name with a `bbox` and, for the screen, `planar.quad` (four `[x, y]` pixel corners: top-left, top-right, bottom-right, bottom-left of the screen's picture) and a `matrix3d`. Render the same project and camera at the same size with `--passes id`: open `<image>_partId.exr` or the image in any viewer and check that the corners sit on the screen's corners (to a pixel or two). Paste the `matrix3d` as the `transform` (with `transform-origin: 0 0`, on a `div` of the `contentSize`) over the render in a web page: the div's corners must land on the screen's. A part behind another must show a `visibility.fraction` under 1. Try a camera with a lens shift (*Camera ▸ Optics ▸ Shift*) and a 4:3 frame: the quad must still match. Record the project, the camera and the numbers that do not match.

310. [ ] **The brush's panel stays beside the picture.** Open the example, select the bottle's cap and press `B` (or the brush button in the viewport's toolbar). A panel must open to the right of the picture (in the inspector's place when the window is wide, beside it when it is narrower) with *Brush · Cap*, *Done* and a fold arrow on top, then three numbered steps: *1 What to paint*, *2 The brush*, *3 Paint on the part*; nothing of it may be over the bottle. A one-line chip under the viewport's toolbar must read *Painting on Cap · drag to paint · Esc to finish* (on a touch screen: *one finger paints, two move the view*). If the part has no UVs for painting, press *Make UVs for painting*, then *Effect ▸ Rust*, and drag over the cap with the mouse: a rust stroke must show while you drag, with a circle under the pointer the size of the radius, and one *Ctrl+Z* must take the whole stroke back. Do this at the sizes where it used to cover the part: a window of about 1000 × 668, one of 1024 × 600, and the desktop with *Settings ▸ Accessibility ▸ Interface size* at 150 % or more: at each, the whole bottle must stay visible, and the panel must scroll inside itself when the window is low, with every control reachable. Press the fold arrow: the panel becomes a slim strip with the arrow and *Done*, and the picture widens; press it again to open it. Press *Done* and `Esc` (each in its own run): the panel goes away, the inspector comes back and the chip disappears. On the Android tablet: one finger dragged over the cap paints, a tap paints a dot, two fingers put down together and drawn apart zoom the view and paint nothing, and the panel's buttons and switches are easy to hit with a finger. Record: a screenshot at each size and any control that is hard to reach.

311. [ ] **The toolbar on the left.** Open *Settings ▸ Preferences ▸ Viewport and navigation* and find *Toolbar position* (the search box finds it with *toolbar* or *barra de herramientas*): it must read *Top* by default. Press *Left*: at once, with the Settings window still open, the viewport's tools (select, orbit, the lights and cameras button, move, scale, zoom, the brush, the UV editor, frame all, views, guides, projection, Zones, Meter, lock) must stand as a column down the left edge of the viewport, with the same icons and tooltips, thin horizontal lines between the groups, and the camera chip must stay at the top right. The meter card must stand beside the column, not under it. Select a light, then the text button *Look through* must appear in the column and wrap inside it. Start a pick mode (*Lights ▸* a light's *Place by reflection*) and the brush (`B`): their one-line banners must be centred in the room left, never under the column or the camera chip. Make the window low (about 600 px high, or the desktop with *Interface size* at 150 % or more): the column must scroll up and down with a finger or the wheel, with a soft fade at the bottom edge that disappears when it is at the end, and every button must be reachable; no scroll bar must show. On the Android tablet every button of the column must be easy to hit with a finger (about 40 px). Close and open Repackshot again: the column must still be on the left. Set it back to *Top*: the row returns and the meter card goes back to the corner. Do the same in Spanish. Record: a screenshot of each position at about 1000 × 668 and any control that is cut or hard to reach.

## v0.2.11

299. [ ] **Strands: fur, grass and hair.** Add a plane (*Add ▸ Primitive ▸ Plane*), select it and open its *Strands* section (collapsed at first). Choose the preset *Grass*: in *Fast* the viewport shows thin lines standing on the plane and the status bar says *Strands: approximation (lines)*. Switch to *Full*: after a few seconds of samples the grass has the shading of blades, lit and shadowed by itself. With *Settings ▸ Render engine ▸ Render with ▸ GPU* the graphics card renders it (the meter names the card, not the CPU) and the picture matches *CPU* to the eye: the same blades, highlights and shadows, only noisier or cleaner by the time it took; hair lit from behind (put a light behind the patch and set *Sheen* high) glows through the fibres on both. Try *Short fur*, *Fuzz*, *Brush bristles* and *Long hair*; drag *Length*, *Density* and *Lay* (each drag is one *Undo*) and change *Seed* or press *New arrangement* (another arrangement of the same strands). Set *Density* very high with *Limit* at its maximum (300,000): the page must stay responsive and *Render* must finish. Save the project and open it again: the strands are the same (only the settings are saved; the file stays small). Remove the section with *Remove*. Record: the *Render* time of the *Fuzz* preset at 100,000 strands.

## v0.2.10

298. [ ] **The Android app's native engine and graphics card** (on an Android tablet, not Windows). Install the APK, open *Settings ▸ Render engine*: *Engine ▸ Native* must be selectable, and the engine information must say *native* with the processor's SIMD (*neon*). If it is not, copy the line under *Engine* (it says why, with what the app's browser logged). Then *Render with ▸ GPU* and press *Full*: the picture must appear; if the card cannot render it right, the meter must say *The graphics card failed (…)*, and the CPU must render the picture instead of a grey frame. Record: the tablet, the Android version, and those two lines.

## v0.2.9

294. [ ] **The screen at your window's size.** Make the Repackshot window narrow, then low, then both: drag its edge from full screen down to about 800 px wide and 450 px high (and, with a tablet or a convertible, turn it to portrait). With a model open and both side panels showing (from about 1100 px wide), check at each stop that nothing sits on top of anything else: the viewport's toolbar and the camera chip (*Camera 1 · 16:9 · 1920 × 1080*) stay side by side, and when the toolbar does not fit it scrolls (the mouse wheel over it moves it; its cut end fades) until its last button, *Lock camera*, is reachable; the cards at the bottom of the viewport (*Fast · rasterised preview* and the axes with the size) never touch each other or the toolbar, and in a low window the first one keeps only its title and numbers; the top bar never hides the application menu or *Render…* and its middle group (workspaces, undo, *Fast · Full*) scrolls instead; in the scene panel the five tabs either show their names or only their icons (hover for the name), and the current one is always in view; in the inspector the four levels (*Model*, *Group*, *Part*, *Faces*) are all there, even if a name is cut short with `…`; the status bar's last item, the version, stays visible. Repeat once in Spanish (*Settings ▸ General ▸ Language*), whose words are longer. On the Android tablet app, do the same in landscape and portrait and also check that every control of the top bar, the viewport toolbar and the scene panel's head is easy to hit with a finger. Record: the window size where something overlapped or was cut off, what it was, and a screenshot.

295. [ ] **The panels' edges.** Between each side panel and the viewport there must be a small grey grip, halfway down the edge. Drag it with the mouse: the panel follows and stops at its narrowest and widest. On a touch screen (a touch laptop or the Android tablet app), drag it with a finger: the panel must follow the finger the whole way, not stop after a few pixels or scroll the panel instead. Click the edge and press the arrow keys: the panel grows and shrinks (Shift for bigger steps). Record: the device and whether the finger drag worked.

296. [ ] **The liquid's options.** Right-click a part ▸ *Convert to liquid* ▸ *Water*, select the new liquid and look at its *Liquid* section: *Thickness* and *Surface tension* (both 1.00 ×) and *Surface* (*Standard*). Set *Surface* to *Smooth* and press *Start* in the Physics bar, let it run a couple of seconds and stop: the liquid's skin must look smoother than before on a pool at rest (no faint pattern of the particles), with nothing missing. Press *Ctrl+Z*: *Surface* goes back to *Standard* in one step. Change *Thickness* to 10: the run already on the timeline stays as it was (it is a recording) and *Start* records a new one, the water flowing visibly more slowly. Record the time a second of simulation takes with *Smooth* and with *Standard* (it should be about the same).

297. [ ] **Woven fabrics.** Select a part, *Materials ▸ Fabric* and pick *Woven satin*, then *Woven denim*, *Herringbone tweed* and *Woven jersey* in turn. In the *Fast* view each reads as a fabric with a soft glow at the rim; in the inspector the controls with a "·" dot (*Weave*, the two thread counts, *Thread width*, *Yarn twist*, *Weave relief*, *Highlight width*, *Fraying*) say the render draws them. Render a frame (or switch the viewport to *Full*) and zoom to 100 %: every thread must be there, a satin shows long floats with a narrow highlight across them, denim a diagonal of blue threads with the white weft in between, the tweed a zig-zag that turns every few threads, the jersey rows of V-shaped stitches. Change *Weave* to each of the eight and check the pattern changes at once; raise *Yarn twist* and *Sheen*, then *Fraying* (pale rough patches appear on some crossings and the rest stays); each change is one undo step. Do the same with *Render with ▸ GPU*: it must look the same as the engine's render (a card and a render that disagree is what to report, with the card's name from the meter). Record the card and the time of a 1920 x 1080 render of a satin sphere at 256 samples on the engine and on the card.

## v0.2.8

292. [ ] **Rendering across two computers.** On two Windows computers on the same network (or one Windows and one Linux), start Repackshot on both. On the **helper**: *Settings ▸ Render engine ▸ Help other computers render*, on. Windows may ask whether to let Repackshot through the firewall: allow it for **private networks** only. The row must show the helper's address (`192.168.x.x:47870`), say that the project travels unencrypted, and *Show pairing code* must show a code like `ABCD-EFGH`. On the **other**: *Render with paired computers ▸ Pair with a helper*, type the address and the code, *Pair*: it must say *Paired with* the helper's name, *Check* must answer with a time, and the helper's *Computers that may send work here* must list this computer. Try a wrong code first: it must refuse, and five wrong codes must close the code on the helper. Open a project with a glass or metal part, make a render of about 1920×1080 at 256 samples with *Render with paired computers* **off** and note the time, then on: it must be faster, the line under the row must say how many tiles came from the other computer, and the two images must be identical when saved as PNG (also with the denoiser on). Make an animation of a few frames: each frame is shared. During a render switch the helper's *Help other computers render* off, or pull its network cable: the render must finish on this computer and say a helper stopped answering. *Stop* during a shared render must stop within a few seconds. *Forget* this computer on the helper's list and render again: this computer must render alone. Check that the port is closed when the switch is off (`Test-NetConnection <address> -Port 47870` from the other computer). Record: the two systems, the times, how many tiles came from the helper, any firewall question, and what the page said if anything failed.

293. [ ] **Bake, find the moment, render.** In *Scene ▸ Ambient ▸ Add*, add *Steam from a cup*. Under *Starts on* pick a part (the steam must start from the middle of its top; *A point* shows X, Y and Z instead). Press *Bake*: the line under the buttons must count frames (*Baking · frame n of m*) and *Cancel bake* must stop it with nothing kept; bake again to the end and check that it says *Baked*, with the frames, the grid and how long it took. Drag *Freeze at* and watch the soft points of *Fast* move up; switch to *Full* and check that the smoke is lit like the product (a light behind it makes it glow) and that *Amount* changes how thick it is at once, with no new bake. Move *Rise* or *Swirl*: the line must say the numbers changed since the bake, and the old smoke must still show until you bake again. *Undo* must take the bake away in one step. Save the project, close it and open it again: the smoke must be there without baking. Repeat with *Rising smoke* and *Soft mist plume*, and with a grid of 96 under *Advanced* (the bake takes a minute or two: note how long on this computer). Finally add a second effect (*Haze*) and render a still: the smoke and the haze must both show, and render an animation of a few frames with the playhead moving: the smoke must advance frame by frame.

## v0.2.7

For the graphics card's caustics and passes (G13, G14), the deliverables (Y1–Y9, K6), the camera (N3–N5), the light tools (L1, L8, L9, W2), the lens effects (O3, O6), the room and sample furniture (K2, K7), the UV editor and brush (Y10, E7c), the 3D mouse (Y11), live links (Y12) and the Android update fix.

**The checklists of v0.1.2 to v0.2.6 still apply in full** (points 1 to 280). In addition:

281. [ ] **USDZ for AR, and the GLB.** Open the example (or any project with a wood, a label and a glass part). *Menu ▸ Export ▸ USDZ (AR)…*, leave the choices as they are and *Export…*: the save dialog offers `.usdz`. Send the file to an iPhone or an iPad (AirDrop, Files) and open it: it opens in AR (Quick Look) at the product's real size on a table, with its colours, its wood and its label where they are in Repackshot, and the clear glass see-through. If you have a Vision Pro, the same. Then *Export ▸ glTF binary (.glb)…* with *Include the floor* on and the 512 size, and open it in a glTF viewer (Blender, a browser's glTF viewer, Windows' 3D Viewer): same size, same parts by name, same maps. Record: the device and system, anything that looks different from Repackshot's Fast view, the size on the device against the real product, and the time of the 2048 size.

282. [ ] **3D mouse.** Needs a SpaceMouse or another 3Dconnexion device, and Chrome or Edge (the desktop window cannot choose a device yet: record whether *Connect 3D mouse* says WebHID is missing or fails, and with what message). Open the example, *Settings ▸ Preferences ▸ Input ▸ Connect 3D mouse* (or the palette, *Connect 3D mouse*) and pick the device: the row says *Connected* with its name. Restart and reload the page: it reconnects by itself. Tilt, twist, slide, push and pull: the camera orbits, pans and dollies, the object going the way the puck does; if a direction is wrong record which and the model, and invert that axis in the same Settings block. Select a part: the orbit turns about it and it keeps its place on the screen. Press the first button (*Frame selection or all*) and the second (*Reset view*). Choose the Move tool with a part selected: the puck moves and turns the part. One *Ctrl/⌘ Z* undoes one whole motion. Unplug the device: the row goes back to *No 3D mouse connected*; plug it in again: it reconnects. Record the device model and what each axis did.

283. [ ] **Updating the Android app with the network dropped and the app in the background.** On an Android tablet with an older Repackshot installed, open *Settings ▸ Updates* and start *Install* for the newer APK. (a) Halfway through the download, turn the tablet's Wi-Fi off for 20 seconds and on again: the row keeps *Downloading…* and goes on from where it was (the percentage does not go back to 0), and the update finishes with a single tap on *Install*. Repeat with Wi-Fi off for two minutes: the row says the download did not finish; tap *Install* again and note that it goes on from the part already downloaded. (b) Start the update again and, while it downloads, switch to another app until the download should be over, then come back: Android's confirmation appears by itself, or the row says *Waiting for your confirmation in Android* with *Show the confirmation*. (c) With Android's confirmation up, press Back to leave it: the row offers *Show the confirmation*, and it brings the confirmation back; after *Cancel* in Android's dialog the row offers *Install* again and the tap installs without downloading again. (d) Confirm: Repackshot closes and has to be opened again, as the row says. Record the version before and after, how many taps each case took, and the exact text of the row.

284. [ ] **The Blender add-on.** In Blender 4.x, *Edit ▸ Preferences ▸ Add-ons ▸ Install from Disk…* and choose `addons/blender/repackshot_link.zip` from the Repackshot folder (the portable's, or the one the installer made). Tick *Repackshot Link*. With Repackshot running and a project with a model open, make a collection in Blender with a few objects, then *Properties ▸ Scene ▸ Repackshot Link*: choose the collection, press **Pair** (it must say *Paired with Repackshot*) and **Send to Repackshot**. In Repackshot, with nothing selected, the *Live link* section shows what arrived and a *Replace <model> and link* button: press it. The model must be replaced in one step (*Edit ▸ Undo* puts it back, with the materials you had given its parts), and the section must now list the model with Blender and the collection's name. Give a part a material, change that object in Blender (move a vertex, rename nothing) and save with *Send on save* ticked: the model must update by itself, keeping the material, and the Y2 sheet must **not** open. Rename two objects in Blender and send: the sheet must open and ask. Switch *Auto-update* off, send again: nothing changes until *Update now*. Quit Repackshot and press *Send*: Blender says Repackshot is not running. Start it again and press **Pair**, then *Pair again* in Repackshot and send without pairing in Blender: it must work. Record any message Blender prints in its system console (*Window ▸ Toggle System Console*) and the file `<data>\link\pairing.json` (without its key).
285. [ ] **Caustics and passes on the graphics card.** With *Render with ▸ GPU*, open a scene with a glass ball on a floor under a small light and turn on *Caustics*: the meter names the card and the caustic appears. In the render window, turn on two passes (alpha and depth) and *Finish by noise*, and render: the first time, it says it is preparing the graphics card, and the render stays on the card. Record: the card's model, and how long the first preparation took.
286. [ ] **Presentation mode.** Press `Shift P` on the example: only the product, full screen. Switch variant, camera and studio from the strips, turn the product, press `Esc`: the project is exactly as before, and *Undo* changes nothing it did not change before.
287. [ ] **Replace model.** Import a STEP file, give its parts materials, then *File ▸ Replace model…* with a version where one part moved and one was renamed: the sheet lists what it matched; after *Apply*, the materials stay, and one *Undo* restores the old model.
288. [ ] **Line drawing and material sheet.** Render window ▸ *Line drawing*: make one of the example and open the SVG; the outlines are solid and the hidden lines faint. *Export ▸ Material sheet…*: a sheet of the example's materials as balls with their names, as PNG and PDF.
289. [ ] **Motion blur and camera walk.** In Animation, trace a walk with `W` (three clicks on the floor, `Enter`), turn on the camera's motion blur, and render a few frames: moving parts and the background blur along the motion.
290. [ ] **UV editor and brush.** Select the label, open the UV editor (*Unwrap*, then *Relax*): the stretch map turns more even. Press `B` and paint scratches on the body: one *Undo* removes one stroke, and a render shows them.
291. [ ] **Room and sample furniture.** *Add ▸ Room*, then *Add ▸ Sample furniture* and pick the sofa: it downloads once, shows its licence and author, and opens the import sheet; a second time it opens without the network. Render the room with a sun outside the window: the sun's patch is on the floor.

## v0.2.6

For the GPU phases G9 to G12, recovery, access letters and shortcuts (U8), the product page (Y1), the composition guides (Y5), the CAD detail's cost (Y7) and the first-use guides.

**The checklists of v0.1.2 to v0.2.5 still apply in full** (points 1 to 273). In addition:

274. [ ] **The graphics card renders what went to the CPU before.** On a computer with a graphics card (NVIDIA, AMD or Intel), choose *Settings ▸ Render engine ▸ Render with ▸ GPU*. Open, one after another, a scene with a wax or milk material, a liquid in a glass, an IES light, a traced lens or a fisheye panorama, rain or dust in the air, and a section view. For each one, the meter names the card and gives no reason for the CPU. Render it at 640 × 360 for 30 seconds on the GPU and on the CPU: the two pictures look the same apart from noise. Record: the card's model, and any scene that stayed on the CPU, with the meter's reason.
275. [ ] **Automatic recovery.** Turn on *Settings ▸ General ▸ Automatic recovery* with 1 minute. Change the example, wait two minutes, and close Repackshot without saving (end it from the Task Manager). Open it again: it offers to recover the project. *Recover* brings back the changes; on another try, *Discard* does not ask again.
276. [ ] **Access letters and shortcuts.** Turn on *Settings ▸ Accessibility ▸ Underline access letters in menus*. Alt + M opens the application menu with one letter underlined per entry, and Alt + a letter picks it, in English and in Spanish. In *Settings ▸ Keyboard shortcuts*, give *Render* another key: the keyboard, the tooltip and the command palette follow it. Give it a key another action has: it offers to swap. *Reset all shortcuts* puts everything back after a restart.
277. [ ] **The CAD detail's cost.** Import a STEP file. Under the quality in the import sheet, a line gives about how many triangles, how much memory and how much time. It changes as you change the preset or the chord and angle. Record the line, and the triangle count the status bar shows after importing.
278. [ ] **Composition guides.** In the view bar, *Composition guides* turns on thirds, the golden spiral and the safe areas at once, drawn inside the camera's frame. Render: the picture has no lines. Restart: the choice is still there.
279. [ ] **The product page.** Make two variants of the example and export the render window's *360° viewer* with *All variants* and *One page for all the variants*. Open its `index.html`: the swatches swap the bottle at the same angle, and *Photo* opens a still that closes with Esc. Record how long the export took.
280. [ ] **First-use guides.** On a fresh installation (or after *Help ▸ Feature guides ▸ Show all again*), open the Physics workspace: a guide of six steps points at its controls. It does not come back after a restart. Open the Video workspace and the render window: each shows its own. *Don't show guides again* stops them, and *Help ▸ Feature guides* replays one.

## v0.2.5

For choosing the native engine in the Android app (a P11 fix).

**The checklists of v0.1.2 to v0.2.4 still apply in full** (points 1 to 272). In addition:

273. [ ] **The native engine, chosen in the Android app.** On an Android tablet, install the APK of this version and open *Settings ▸ Render engine*. *Engine ▸ Native* can be chosen; with it, the viewport meter reads *Native* with the number of threads and *NEON*, both with *Render with ▸ CPU* and with the graphics card. If *Native* is still greyed out, hover or press it, and record its message and the *Native engine* line under the engine's version: they say why the app's engine did not answer.

## v0.2.4

For the Windows on ARM packages (P12).

**The checklists of v0.1.2 to v0.2.3 still apply in full** (points 1 to 271). In addition:

272. [ ] **Windows on ARM.** On a Windows on ARM computer (a Snapdragon laptop, for instance), install `windows-arm64-setup.exe`. It installs without complaint, and Repackshot opens in its own window. In *Settings ▸ Render engine ▸ Render with* ▸ *CPU*, the viewport meter reads *Native* with the number of threads and *NEON*. Render the example at 640 × 360 for 30 seconds with this version and with the x64 one (`windows-x64-setup.exe`, emulated), and record both sample counts. On an x64 computer, run `windows-arm64-setup.exe`: it must refuse, saying it is for Windows on ARM, and install nothing. Record: the computer's model, both sample counts and the meter's exact line.

## v0.2.3

For rain as drops (S3) and the native engine in the Android app (P11).

**The checklists of v0.1.2 to v0.2.2 still apply in full** (points 1 to 269). In addition:

270. [ ] **Rain as drops.** Open the example in *Full* mode and add *Ambient ▸ Rain*: small drops fall around the bottle, not streaks. Zoom in close to the cap: each drop has a round body and a thin tip pointing up, against its fall. Open a project saved by v0.2.2 with rain in it: its rain is still streaks.
271. [ ] **The native engine in the Android app.** On an Android tablet (ARM, a Snapdragon for instance), install the APK of this version over the previous one and open the app. Your projects and library are still there. With *Settings ▸ Render engine ▸ Render with* ▸ *CPU*, the viewport meter reads *Native* with the number of threads and *NEON*, not the browser engine. Render the example at 640 × 360 for 30 seconds with that version and with the previous one, and record both sample counts. Import a model, save a render (it goes to *Downloads/Repackshot*) and check for updates: all three work as before. Record: the tablet's model, Android version, both sample counts, and the meter's exact line. If the meter does not say *Native*, run `adb logcat -s Repackshot` while opening the app and attach the lines that start with `engine:`.

## v0.2.2

For the node materials, the wear, the wood and the fabric on the graphics card (G7, G8).

**The checklists of v0.1.2 to v0.2.1 still apply in full** (points 1 to 267). In addition:

268. [ ] **Node materials and wear on the graphics card.** *Settings ▸ Render engine ▸ Render with* ▸ *GPU* (its line names the card; if it says there is none, record that and stop here). Open the example in *Full* mode, give the *Body* *Other ▸ Tyre, old and cracked* and the *Cap* *Tyre, new*: the meter reads *GPU · (the card)* with no reason for the CPU, and the body shows its patches and, from close, its cracks. Switch to *CPU*: the same picture, slower (record both times to 256 samples). Back on *GPU*, select the *Base*, open *Wear* and press *Old*: the card still renders, with worn edges and dirt. Open the material editor of the body in *Nodes* and move a colour of its ramp: the viewport follows at once, with no wait. The first time a node material is shown after an update the view may wait a few seconds (record how many).
269. [ ] **Wood and fabric on the graphics card.** With *Render with* ▸ *GPU* and the example in *Full* mode: give the *Body* *Pine*, the *Cap* *Walnut* and the *Base* *Bamboo*: the meter keeps reading *GPU · (the card)*; the pine shows its rings and, on a model big enough, its knots. Zoom in on the body until the grain is clear and compare with *CPU*: the same rings in the same places. Give the body *Denim* and the cap *Satin*: from close the twill's diagonal and the threads show, and the satin's highlight is stretched across them. Give the body *Oak* and *Wear ▸ Old*: the card still renders it. Record the time to 256 samples of each on *GPU* and on *CPU*.

## v0.2.1

For the three tyres of the materials catalogue (M6).

**The checklists of v0.1.2 to v0.2.0 still apply in full** (points 1 to 266). In addition:

267. [ ] **Tyres.** Open the example, select the *Body* and open the catalogue's *Other* category: *Tyre, new*, *Tyre, used* and *Tyre, old and cracked* are there, each with its thumbnail. Give the body each in turn, in *Full* mode: the new one is nearly black with a soft sheen, the used one matt, the old one greyer with brown patches and pale stains; zoom in close on the old one: thin dark cracks, a centimetre or so apart. The material's mode is *Nodes*, and the node editor shows its graph. Switch it to *Simple*: it asks first, as it does for any graph; accept: the colour and roughness stay about the same, without the detail; *Ctrl+Z* gives the nodes back. With *Settings ▸ Render engine ▸ Render with ▸ GPU*, the meter says the CPU renders this scene (node materials are not on the GPU yet); render one image of the old tyre and open it.

## v0.2.0

For the variants (V1b) and image adjustments (E5b-2b) everywhere, the GPU (G1 to G6), wear (E7b), the light mixer and the new passes (K8), colour spaces (C3), output templates (R1), the 360° viewer (R2), focus stacking (O5) and footage and sound (N7).

**The checklists of v0.1.2 to v0.1.34 still apply in full** (points 1 to 254). In addition:

255. [ ] **Variants everywhere.** With the two variants of point 254: each row of the tab has a picture of its look. *Render…* ▸ *Animation*, output *Video*, *Variant* ▸ *All variants*, a short range and few samples: two videos, one per variant. Save the project and, from its folder, run `repackshot-cli.cmd info <project>.repack` (it lists the variants) and `repackshot-cli.cmd render <project>.repack -o out --variant all --samples 16`: two images in `out`. With an AI model installed, render one variant with AI post-processing on: the AI image shows that variant.
256. [ ] **The image adjustments everywhere.** Open the example in *Fast* mode: each slider of *Scene ▸ Image* changes the picture as you move it, and the background does not jump when the first one leaves 0. *Camera ▸ Filters ▸ Add filter*: the background keeps its tone. With *Vignette* 1 and *Saturation* −1, *Render…* and open the job's live view: it is grey with dark corners while it renders. Save the project and render it with `repackshot-cli.cmd render`: the same.
257. [ ] **Render with the GPU.** Open the example in *Full* mode. *Settings ▸ Render engine ▸ Render with*: its line names the graphics card (record it as written; if it says there is none, record that and stop here). Choose *GPU*: the meter reads *GPU · (the card)*, the samples grow much faster. Compare with *CPU*: the same picture, rounded edges included. *Measure performance* with each: record both numbers. Give the body a wax or a milk: the meter names translucent solids and the CPU renders. *Render…* an image on *GPU* and open the file. On *Automatic* the example is rendered by the card. Leave it on *GPU* for five minutes while using other programs: nothing freezes.
258. [ ] **More scenes on the GPU.** With *Render with* ▸ *GPU* and the example in *Full* mode: *Environment* ▸ *HDRI* with a file of yours, then *Sky*, then a background image and a gradient: the meter keeps naming the card, and *CPU* gives the same picture. Give the cap an emitter (*Neutral LED*) and the collar a plastic: the card still renders. With the collar in chrome the caustics turn on and the meter says the CPU renders. Put an image and a label of yours on the body and an opacity of 0.5 on the cap: the same. Give the body *Tinted glass* and the cap *Perfume crystal*: the same (with a small light or a sun the caustics turn on and the CPU renders). The first time each kind of scene is shown it may wait a few seconds (record the longest).
259. [ ] **Wear everywhere.** With a new project, import a model whose edges are modelled round (a STEP with fillets of 1 to 3 mm) or use one of your own. Give a part *Car paint*, open *Wear* and press *Old* with *Worn edges* at 1: in *Full* mode the fillets show the bare metal as the sharp edges do, and the flat faces do not. *Follow the scene* is on; switch it off: the fillets are clean and the sharp edges stay worn; undo. Stand one part on another with *Dirt in crevices* at 1: there is dirt round the joint on both, and none when the upper one is lifted well away. With *Dust* at 1, turn a part 90°: the dust is on what faces up now. Put one worn material on several parts: in *Fast* mode no two repeat the pattern, and with *Vary per part* off they do. The material's sphere in the panel shows patina, scratches and dust. Open a project saved by v0.1.34 with wear on it: it looks as it did, and *Follow the scene* is off. Record the seconds a Full image of it takes with the switch off and on.
260. [ ] **The light mixer, and the shadow and reflection passes.** Open the example with the *Three-point* setup and press *Scene ▸ Light ▸ Light mixer…* ▸ *Render the groups*: a row appears for the environment and for each light. Move *Environment* to 0.3 and *Key* to 2 and give it an orange: the picture follows at once. *Save as studio*, named *Evening*: it is in the *Studios* tab and the open scene has not changed. *Apply to the scene*: the viewport takes that light, and one *Undo* brings the old one back. Then the passes: Open the example with a light setup, *Render…* ▸ *Image*, format *PNG*, *Transparent background* on, and in *Passes* press *Alpha*, *Shadow* and *Reflection*, *PNG 16-bit*. Render: three more files appear beside the image (`_alpha`, `_shadow`, `_reflection`). Open `_shadow.png` in an image editor: it is a black layer with the bottle's shadow as its transparency, empty where the bottle stands. In the editor put a coloured page at the bottom, the shadow over it and the image of the bottle (cut out with `_alpha.png`) on top: the bottle stands on the page with its shadow and no pale line around it. `_reflection.png` shows only the shine: the paper label is nearly black, the chrome collar is whole. Switch *Scene ▸ Contact shadow* off: the note under *Passes* says the shadow pass will be empty.
261. [ ] **Colour spaces.** Open the example and give its body a strong colour. *Render… ▸ PNG 8-bit*, *Colour space* ▸ *sRGB*, a small size: render. The same with *Display P3* and with *Adobe RGB (1998) compatible*. The three look the same in the results viewer, in the system's photo viewer and in a browser; in an image editor that shows the profile its name starts with *Repackshot*. Choose *16-bit*: *Linear sRGB* is in the list; back to *8-bit*, it is gone and the row says *sRGB*. Choose *TIFF 16-bit* and *Adobe RGB (1998) compatible* and open the file in the editor you use for print: record which editor and whether it names the profile without asking. *RAW (DNG)*: the row is disabled and says why. Save the project and run `repackshot-cli.cmd render <project>.repack -o p3.png --samples 16 --colour-space display-p3`: `p3.png` looks like the others.
262. [ ] **Output templates.** Open the example and note the view. *Render…* ▸ *Output for*: choose *Amazon, main image*, *Transparent cut-out* and *Story 9:16*; the source of Amazon's opens its page in the browser. In *Name*, `{project}_{output}`; few samples; *Render*: three files of 2000 × 2000, 2000 × 2000 and 1080 × 1920, the bottle centred and large in each, pure white around it in the first (check it with a colour picker) and nothing in the second; the view is where it was. Choose only Amazon's, *Save as my template…*, make it 400 × 400 and *Product fills* 50 %: the window says what it does not meet; Ctrl Z gives each step back. With *Contact shadow* on in the *Product* section, *Keep the contact shadow* and render: the result says the share around the product that is not white. Save, close and open the project: the template is there.
263. [ ] **The 360° viewer.** Open the example. *Render…* ▸ *360° viewer*, *Views per turn* 24, *Heights* 2, *Turns by itself* on, width 800, 64 samples, a folder of yours as destination, *Render*. The queue counts *View … of 48*; at the end a window shows the code to embed: *Copy* and paste it in Notepad. In the folder there are a `…_360.zip` and a `…_360.html`. Double-click the HTML file: it turns by itself until you touch it; drag it, use the wheel, the arrow keys (up and down change the height), `+`, `-`, a double click and full screen, and a finger if the screen takes it. Unpack the ZIP and open its `index.html`: the same. Turn off the network and try again: the same. Repeat with *What turns* ▸ *The camera*: the highlights stay on the product and the background goes by. The scene in Repackshot is as it was. Record the time the render took and the size of both files.
264. [ ] **Focus stacking.** Open the example and zoom in until the bottle fills the frame. *Camera*: *Aperture* 1.4, then **Focus stacking** on: the line under *Shots* says how many and why; *Aperture* 5.6 lowers the number; back to 1.4. *Sharp between ▸ Two distances ▸ Click two points*: click the cap and then the base: *From* and *To* change and a note names the two parts; one `Ctrl+Z` takes them back. *The product* again, *Keep the shots* on. *Render…* at 960 pixels wide and 32 samples: the window says *× (n) shots*, the queue reads *Shot 1 of (n)*, and the folder ends with one file per shot and the merged image, sharp from the cap to the base with the background blurred. Render again with *Merge by ▸ Contrast*. Start it once more and press *Pause* after the third shot: a `-partial` image is saved. Record the number of shots, the time, and any light rim round the bottle.
265. [ ] **Footage and sound from outside.** In the *Video* workspace press **Import media…** and choose a video from a phone or a camera, a photograph, and a song (MP3 or WAV) in one go: each is listed under *From outside* with its length, size and, for the video, its fps and *with sound*; the line at the end says how many MB the project carries. A video the system does not decode must say so by its name (record which). Press the **+** of the video and of the photograph, go to the start and press the **+** of the song: it is on *Sound 1* with its waveform. Give it *Volume* 40 % and *Fade out* 2 s. *Play*: people's lips or a clap in the video are in step with their sound; the music goes down at the end. Click the video's clip and switch **Sound** off: only the music is heard; on again. Drag the song to *Sound 2*, trim it by an edge, `Ctrl Z` twice. Press **Export video** as MP4 and then as WebM: both open in the Windows player with picture and sound in step (record it if either has no sound, and what the line under the format said). Save the project, close Repackshot, open it again: the files are there and it plays. With a video of more than 200 MB: it comes in as *linked*; after saving and opening again the workspace names it and **Locate…** takes the same file.
266. [ ] **The HDRI library.** In the right panel with nothing selected, *Environment ▸ Type ▸ HDRI file*: eight previews in three columns, each with its author in the tooltip and the licence under them. Click each: the viewport takes it in a moment, in *Fast* and in *Full*. *Undo* goes back to the one before. Save the project, close it and open it: the HDRI is there. Record the time the first click took in *Full*.

## v0.1.34

For an effect's animation from Physics (WS5), the image adjustments (E5b-2a), visible wear (E7) and product variants (V1).

**The checklists of v0.1.2 to v0.1.33 still apply in full** (points 1 to 250). In addition:

251. [ ] **An effect's animation from Physics.** In the *Physics* workspace, with a new project: add a *Box* (application menu ▸ *Add*), raise it with the Move tool and press *Drop*. When it stops, the **Recording** row under the physics bar says how long it is and *1 body*. Press its play button: the box falls again in the viewport; drag the slider: it follows. Press **Render animation…**: the render window opens in *Animation* mode with *From–to* set to the recording; choose *Video*, a small size and few samples, and *Render*. The video appears in *Animation ▸ Project results* and plays the fall. *Reset* in *Physics* takes the recording away (*Nothing recorded yet…*).
252. [ ] **The image adjustments.** Open the example and switch the viewport to *Full*. In the right panel with nothing selected, *Scene ▸ Image*: move **Vignette** to 1: the corners of the camera's frame darken within a moment and the sample count in the meter keeps growing (the image does not start over). **Saturation** to −1: the picture is grey; back to 0. **Glow** to 1: a soft halo around the brightest highlight. **Contrast** and **Sharpen** change the picture too. Leave Vignette at 0.6 and Saturation at −1 and press *Render…* ▸ *Render*: the saved file is grey and has the dark corners, as the viewport showed. In *Fast* mode the picture has neither, and the note under the sliders says so. *Ctrl+Z* takes each change back, one at a time.
253. [ ] **Visible wear.** Open the example, select the *Body* and open its *Wear* section: *New* is pressed and *Amount* is 0; the note says wear is drawn in Full mode and in the render. In *Fast* mode press the basic **Everything at once**: within a few seconds the body shows blotches and scratches. Switch to *Full*: the image starts over and the body also has pale worn edges where it folds and dust on its shoulder. Press **Dusty**: only what faces up is dusty. Press *New*: the body is clean again. *Render…* ▸ *Render* with **Workshop** on: the saved file shows the wear. Open a project saved with an earlier version: it looks as it did (its materials say *New*). *Ctrl+Z* takes each change back.
254. [ ] **Product variants.** Open the example and the **Variants** tab of the left panel (the fifth; the five tabs fit). Press *Save this look as a variant*, name it *Blue*: it is listed as *On the scene*. In *Parts*, select the *Body* and give it *Copper* from the catalogue; back in *Variants*, *Blue* says *Changes 1 part(s)*. Save the look as *Copper*. Click *Blue*: the body is blue again; *Ctrl+Z* gives the copper back. Open *Render…*: the **Variant** row lists *The product as it is*, *Blue*, *Copper* and *All variants (2)*. Choose *All variants*, put the *Variant* chip in the name, and *Render*: two files, one per variant, with the two bottles; the scene still shows the look it had. Save the project, open it again: the two variants are there.

## v0.1.33

For the workspaces of the top bar (WS1), the product animator and the project's results (WS2), the Video workspace (WS3) and the Physics workspace (WS4).

**The checklists of v0.1.2 to v0.1.32 still apply in full** (points 1 to 244), reading *the Animation, Physics or Queue button of the bottom bar* as *the Animation, Physics or Queue tab of the top bar*, and *Render…* as the button at the far right of the top bar. In addition:

245. [ ] **The workspaces.** The top bar shows *Render*, *Animation*, *Physics*, *Video* and *Queue* left of the undo and redo arrows, and *Render…* at its far right; there is no bar under the viewport and no theme button in the top bar (the theme is in the application menu and in *Settings ▸ General*). Load the example and press *Animation*: the timeline appears under the viewport; drag its top edge up and down: it grows and shrinks, and the viewport with it. *Physics*: the physics bar. *Queue*: the queue and the history fill the window; *Render*: the scene is back exactly as it was. With the window narrowed to about 1100 px the tabs keep only their icons, and hovering one says its name.
246. [ ] **The product animator.** Load the example, press *Animation* and click the *Cap* in the scene tree. The right panel shows the quick moves, the first group named *Cap*. Press **Open**: a bar *opens 90° · 2 s · smooth* appears in the timeline and the viewport draws a line across the cap and an arc. Press *Play*: the cap swings open about that edge, away from the bottle. In the properties, *Hinge on*: click another dot of the grid: the line moves to that edge and the cap opens about it. *Open the other way* turns it round. Switch *There and back* on and play: it opens and closes. Undo (`Ctrl Z`) takes each step back. Then *Unscrew* on the cap and *Turntable*: each adds its bar.
247. [ ] **The project's results.** In the same workspace press *Render animation…* in the box at the right of the timeline, choose *Video*, a small size and few samples, and *Render*. When it finishes, the video is listed in *Project results* with its seconds and frames; click it: it plays in the box. Close Repackshot and open it again: the video is still in *Queue ▸ History* and plays from the Animation workspace once the project (saved after rendering) is open.
248. [ ] **The Video workspace.** With a video and an image rendered from the project (point 247, and *Render…* in *Image* mode), press the **Video** tab: both are listed under *Footage*. Press the **+** of the video, double-click the image, and add the video again: three clips on the track, and the monitor shows the first. Press *Play*: it plays through. Click the last clip and choose *Transition ▸ Cross dissolve*: it mixes with the image. Drag an edge of the image's clip: it gets shorter. Move the playhead inside a clip and press `S`: it splits; `Ctrl Z` joins it. Drag a clip past another: they swap. *+ Title*, type a text: it shows over the picture.
249. [ ] **Exporting the edit.** In the same workspace press **Export video**: a bar counts the frames, the file is saved where renders go, and it appears under *Footage* and in *Animation ▸ Project results*, where it plays. Open the saved file in the system's player: it is the edit, with its transition and its title.
250. [ ] **The Physics workspace.** Load the example and press the **Physics** tab. With nothing selected the right panel shows *Stop after* (30 s), *Everything falls*, *Nothing moves* and the scene's *Ambient* section; the table under the viewport says *7 parts stay still*. Press **Everything falls**: five bodies are listed. Click the *Cap* row: the panel shows *Behaves like*; press **Rubber**: Friction 0.9 and Bounciness 0.8 appear below, and the row says *Cap · Rubber*. Set *Stop after* to 2 s (click the viewport's empty area first) and press **Start**: the parts fall apart and the run stops at rest or at 2 s; **Reset** puts them back. **Nothing moves** empties the table. Point 244 (cloth from the material) now stays in the *Render* workspace when the switch is pressed: open *Physics* to press *Start*.

## v0.1.32

**The checklists of v0.1.2 to v0.1.31 still apply in full** (points 1 to 240). In addition:

For project files that open with a double-click (P10), liquid sources (S7b) and cloth from the material (S9c).

241. [ ] **A project opens with a double-click.** Install with the installer (or let the application update itself). In Explorer, a `.repack` shows the white sheet with the sphere and the type *Repackshot project*. With Repackshot closed, double-click one: it opens with that project. With Repackshot open on another project, double-click a second `.repack`: a new window opens with it and the first window keeps its own. A path with spaces and accents must open too.
242. [ ] **Uninstalling takes the file type away.** Uninstall: `.repack` files go back to the blank icon and a double-click asks which program to use.
243. [ ] **A liquid source.** Import or build a small part above a glass or a bowl (a *Box* primitive will do). Right-click it ▸ *Convert to liquid source* ▸ *Water*: the part stays, a liquid part named after it appears, selected, and its *Liquid* section has *Flow*, *Pressure*, *Direction*, *Cone* and *Runs for* with the line *Leaves at … m/s as a jet … mm across*. *Start* in the physics bar: water comes out under the part, falls into the glass and stays in it; the bar counts the particles as they pour. Move the part and *Start* again: the water comes from where it is now. Raise *Pressure*: the jet is thinner and faster. Record the time a three-second run takes.
244. [ ] **Cloth from the material.** Add a *Box* and, above it, a *Plane* larger than the box (move it up with the Move tool). Give the plane *Denim* from the catalogue: its *Material* section ends with **Physics ▸ Simulate physics**. Switch it on: the physics bar opens and says *Start simulates: 1 cloth part*; *Start*: the plane falls over the box and drapes. *Reset*, lower *Folds* to 0.2 in the material and *Start* again: it folds more. Then right-click the box ▸ *Simulate as cloth* and *Start*: the box itself goes soft.

## v0.1.31

**The checklists of v0.1.2 to v0.1.30 still apply in full** (points 1 to 239). In addition:

For the missing files of a model in the import sheet.

240. [ ] **Missing files of a model.** Put an OBJ, its `.mtl` and the images the `.mtl` names in a folder with a subfolder for the images. *Import model* and choose the OBJ alone: the sheet must show *Missing files: 1* with the `.mtl`. *Search a folder…* and choose the folder: the window stays open, a message says *Found 1 of 1 missing files*, and the section goes away, because the images in the subfolder were found in the same search. *Import* brings the materials with their images. Choose the OBJ alone again and press *Ignore*: the section goes away and *Import* brings the model grey.

## v0.1.30

**The checklists of v0.1.2 to v0.1.29 still apply in full** (points 1 to 236). In addition:

For the application closing after a file dialog (B2) and CLI and MCP in Settings (P8b).

237. [ ] **A file dialog leaves the application open.** With the application just started (nothing unsaved), *Import model*, choose any model and open it: the application stays open and the import sheet shows. Again with *Cancel* in the dialog, with *Open project*, and with *Save project as…*: it stays open every time.
238. [ ] **Dragging a model onto the window** (STL, FBX, 3DM): the import sheet shows and the application stays open. If it closes, attach `<data>\logs\repackshot.log`: its last lines say why.
239. [ ] **Settings ▸ CLI and MCP.** In the portable, it shows the path of `repackshot-cli.cmd` and of `rt.exe`, and Node.js with its version (or that it is not found). *Copy* on the render command, then paste it in PowerShell in a folder with a `.repack`: the images are written to `renders`. In the installed copy, the section says which downloads carry the command line.

## v0.1.29

**The checklists of v0.1.2 to v0.1.28 still apply in full** (points 1 to 232). In addition:

For files of other programs (I4) and renders without a window (P8).

233. [ ] **A SolidWorks file says what to do.** Drag a `.sldprt` or `.sldasm` onto the window, and choose one with *Import model* (*All files*): neither closes or freezes the application, nothing is imported, and the message names SolidWorks and recommends STEP (AP214) or IGES. Saved from SolidWorks as STEP and imported, the parts come in separate, with their colours.
234. [ ] **The faces of a Rhino model.** Import a `.3dm` with a polysurface saved with its render meshes: with *Faces* (left panel) a click selects one whole face of it, and *Separate parts ▸ By CAD face* in the import sheet makes a part of each face.
235. [ ] **Rendering from the command line.** In the portable's folder, in a terminal: `repackshot-cli.cmd render <a project>.repack -o test.png --size 640x360 --samples 32` writes `test.png` like a render of the same project in the application (Node.js 22 must be installed); `rt.exe --help` answers.
236. [ ] **What to record when reporting.** The message of 233 verbatim, and the terminal's output of 235 if it failed.

## v0.1.28

**The checklists of v0.1.2 to v0.1.27 still apply in full** (points 1 to 224). In addition:

For water that reads as water (S3g).

225. [ ] **A streak, not beads.** On the example bottle add *Rain* with *On the parts* and click *Start*; pause after 10 s. In *Fast* and in a render in *Full*, a drop that ran down the body must leave a continuous wet streak behind it, with no line of equal round beads.
226. [ ] **Drops their size.** Close on the shoulder while it rains: just after two drops merge, the merged drop must not look larger than the two were; a drop hanging under an edge must stay where it is held and stretch below it, not shrink.
227. [ ] **Pearls only where they belong.** On a part whose material is paper (the example's label), a drop that runs fast may leave a few small drops behind it, far apart and of different sizes; on the painted body and the gold cap, none.
228. [ ] **What to record when reporting.** A render in *Full* of 225 close on the body and one of 226 on the shoulder. If something fails, the message verbatim and the `<data>\logs\` folder.

For liquids (S7).

229. [ ] **Convert to liquid.** On the example bottle, right-click the *Cap* in the scene tree ▸ *Convert to liquid* ▸ *Honey*. The cap must disappear, *Cap (Honey)* appear at the end of the tree, selected, with its *Liquid* section in the inspector (*About … particles at … mm*), and the physics drawer open. *Undo* must bring the cap back in one step, and *Redo* make the honey again.
230. [ ] **Pour it.** Click *Start*. The bar must count the particles (*Liquid: … particles*) and the honey must flow down over the collar and the bottle's shoulders in *Fast*; it must not go through the bottle. Pause after a second or two, switch to *Full* and render: the honey's surface must be the one *Fast* shows, amber and clear. *Reset* must take the recording away (the cap's shape comes back as the liquid part's).
231. [ ] **A liquid in a glass.** Make a glass (a *Tube* primitive standing on the floor, with *Clear glass*) and a *Cylinder* inside it a little narrower and shorter, raised a few millimetres; convert the cylinder to *Water* and *Start*. The water must settle at the bottom of the tube without leaking through its wall or the floor; in a *Full* render, where the water touches the glass there must be no bright line of air between them.
232. [ ] **What to record when reporting.** A screenshot of 230 in *Fast* and the renders of 230 and 231, the version in *Settings ▸ About* (an older desktop launcher shows a note in the *Liquid* section). If something fails, the message verbatim and the `<data>\logs\` folder.

## v0.1.27

**The checklists of v0.1.2 to v0.1.26 still apply in full** (points 1 to 219). In addition:

For the completed update window (needs a published version newer than the one being tested: test with v0.1.26 once this one is out, with *Settings ▸ Updates ▸ Check at startup* on, its default).

220. [ ] **What changed.** Start the older version: the window that asks about this one must carry a small *What changed* with the first novelties of this version's notes, in plain words (no markdown signs, no links).
221. [ ] **The window's options are the section's.** The window must offer *Install and restart*, *Release notes*, *Skip this version* and *Later* — the same main button *Settings ▸ Updates* shows for the version.
222. [ ] **The install is followed in the window.** Click *Install and restart*: the window must stay and show where the install is (downloading with its bar, verifying, installing) with *Cancel the update* until the files start changing; if the restart waits (for example, *Cancel* at the question about unsaved changes), the window must offer *Restart now*.
223. [ ] **Skip this version.** In the window, click *Skip this version*: the window and the status-bar line must go. Start the program again: this version must not be announced again — but *Settings ▸ Updates* must still offer it. (A later version, when there is one, must be announced again.)
224. [ ] **What to record when reporting.** A screenshot of the window in 220 and whether 221 to 223 behaved as written. If the window never appeared, the version you started from and the `<data>\logs\` folder.

## v0.1.26

**The checklists of v0.1.2 to v0.1.25 still apply in full** (points 1 to 214). In addition:

For the update window at startup (needs a published version newer than the one being tested: test with v0.1.25 once this one is out, with *Settings ▸ Updates ▸ Check at startup* on, its default).

215. [ ] **The window asks at startup.** Start the program: as the application opens, a window must ask about the new version, naming it and when it was published, with *Install and restart*, *Release notes* and *Later*. Before this version only a line of the status bar said so.
216. [ ] **Later leaves the status-bar line.** Answer *Later* (or press `Esc`, or click outside the window): the window closes and the offer stays as the status-bar line, whose own *Later* dismisses it for good. The window does not ask twice about the same version in the same session.
217. [ ] **Release notes from the window.** When the window asks again (a later start, a newer version), click *Release notes*: the release's page must open in the browser and the window closes; the status-bar line stays.
218. [ ] **A manual check opens no window.** In *Settings ▸ Updates*, click *Check for updates*: with a newer version available, only the status-bar line appears — the window belongs to the automatic check at startup.
219. [ ] **What to record when reporting.** A screenshot of the window in 215 and whether 216 to 218 behaved as written. If the window never appeared, the version you started from, that *Check at startup* was on, and the `<data>\logs\` folder.

## v0.1.25

**The checklists of v0.1.2 to v0.1.24 still apply in full** (points 1 to 209). In addition:

For the connection test's result.

210. [ ] **The result stays.** In *Settings ▸ AI ▸ Model by API*, with a key stored for the endpoint's host, click *Test connection*: when the test finishes, its result line must still be there (before this version it was wiped as the test ended, and the test seemed to say nothing). Then change something in the endpoint (for example the URL): the old result must go away, because it no longer describes what is configured.
211. [ ] **A failing test stays readable too.** Paste a wrong key and click *Test connection*: the failure must be reported in words and stay on screen long enough to read and copy it.

For opening a project at startup.

212. [ ] **A project file opens the program with the project.** Save a project as `test.repack`. Associate `.repack` with Repackshot (right-click the file, *Open with*, choose `repackshot.exe`), then double-click `test.repack`: the program must start with that project open — its name in the header, its parts in the panel — and must not close silently (that silent close was the bug this version fixes).
213. [ ] **Open project in the empty state.** Start the program with no project: the empty viewport must offer *Open project* next to *Import model*. Click it, choose `test.repack` in the dialog: the project must open, with its name in the header.
214. [ ] **What to record when reporting.** A screenshot of the result line in 210 after the test has finished, and of the header and parts panel in 212. If 212 fails, whether the program opened at all, and the `<data>\logs\` folder.

## v0.1.24

**The checklists of v0.1.2 to v0.1.23 still apply in full** (points 1 to 194). In addition:

For the API presets and the connection test.

195. [ ] **Google Gemini preset.** In *Settings ▸ AI ▸ Model by API*, choose *Google · Gemini image*: the endpoint must read `POST https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent`, the key header must read `x-goog-api-key` with nothing before it, and the note must say the preset is written from the service's public documentation and not tried against the live service. Paste a key for that host and save it: the row must say `Stored for generativelanguage.googleapis.com: ••••<last 4>`.
196. [ ] **xAI Grok Imagine preset.** Choose *xAI · Grok Imagine*: the endpoint must read `POST https://api.x.ai/v1/images/edits`, `Authorization: Bearer`, the model `grok-imagine-image-2.0`, and the answer path `data.0.b64_json`.
197. [ ] **Test connection, working.** With a valid key stored for the endpoint's host, click *Test connection*: it must report that the service answered with an image. This makes one real call — a 512 × 512 grey tile with the prompt *Return this image unchanged.* — which the service may charge.
198. [ ] **Test connection, failing.** Remove the stored key (or paste a wrong one) and click *Test connection*: it must report the failure in words — the service's own error, e.g. its auth error — and must not hang or crash.
199. [ ] **The AI switch turns on.** With a valid endpoint and key configured, turn AI processing on in the render window: the switch must stay on, and it must not jump to Settings. With no endpoint configured at all, turning it on must open Settings (that is the intended behaviour for a missing endpoint).
200. [ ] **What to record when reporting.** Screenshots of 195 and 196, the exact result lines of 197 and 198, and the state of the switch in 199. If something fails, the message verbatim and the `<data>\logs\` folder.

For the partial image on stop.

201. [ ] **Pause saves the image so far.** Start a render with a long budget (e.g. 256 samples), let a few passes run and Pause the queue: a file `<name>-partial` must appear next to the job's output, and the results history must gain an entry named `<name>-partial`, marked *Partial*, with the samples it reached. The job goes back to *Waiting*.
202. [ ] **Resume restarts, the partial stays.** Resume the paused job: it must start over from 0 samples, and the `-partial` file and its history entry must still be there when it finishes.
203. [ ] **Stop saves the image so far.** Start a render and *Stop* the job being rendered: the job ends *Cancelled* and the `-partial` file and its history entry must be there.
204. [ ] **A partial stopped mid-pass is not too bright.** Start a render and Pause it just after a pass has begun (before it finishes): the `-partial` image must show the scene at the samples reported, with no tile or region visibly brighter than the rest.
205. [ ] **A video's stopped frame.** Start an animation/video job and Pause it mid-way: the stopped frame must be saved as a `<name>-partial.png` image — not fed to the encoder — and the job goes back to *Waiting*.
206. [ ] **What to record when reporting.** The `-partial` files of 201 and 203, screenshots of the history entries with their samples, and the stopped frame of 205. If something fails, the message verbatim and the `<data>\logs\` folder.

For the render shortcuts.

207. [ ] **Ctrl/⌘ ⏎ while typing does not render.** With the render window open, click into a text field (e.g. the AI prompt), type something and press Ctrl/⌘ ⏎: no job must start and the queue must stay as it was.
208. [ ] **Ctrl/⌘ ⏎ outside a field still renders.** With the focus outside any field (e.g. after clicking the window's background), press Ctrl/⌘ ⏎: the render must run — or the render window must open if it was closed.
209. [ ] **What to record when reporting.** The queue state before and after 207, and the render that 208 started. If something fails, the message verbatim and the `<data>\logs\` folder.

## v0.1.23

**The checklists of v0.1.2 to v0.1.22 still apply in full** (points 1 to 161). In addition:

For moving parts, the studio floor, the set's fine samples and the dust's grains (S3e).

162. [ ] **A falling part gets wet.** Raise the example bottle (or any part) a little above the floor, set its role to *Dynamic*, add *Rain* with *On the parts* and click *Start*. Pause just after it lands: in *Fast* it must have drops on the faces that met the rain while it fell, and they must move with it in the clip.
163. [ ] **The studio floor.** With *Studio ▸ Floor* and *Shadow* on, no set floor over it (on the example, switch off *Backdrop* and *Set floor* under *Scene ▸ In the set*) and *Rain* with *On the parts*, run for a few seconds and pause: in *Fast* and in a render in *Full* the floor around the product must look darker and glossy where wet, and a dry patch must stay under the product (and under anything that shelters the floor).
164. [ ] **Dust on the set and its grains.** Put the product on a set with a large floor card (for example *Fragrance*), add *Dust cloud* with *On the parts* and run for a minute: in a render in *Full*, the edge of the dust shadow on the card must be smooth, not in steps, and close up the dust must show small grains over its layer.
165. [ ] **What to record when reporting.** A screenshot of 162 in *Fast*, and the renders of 163 and 164. If something fails, the message verbatim and the `<data>\logs\` folder.

For cloth (S9).

166. [ ] **Drape over the part.** Open the example (or put a box on the floor), right click the product in the tree and choose *Drape over the part*. A sheet named *Cloth* must appear above it, the physics bar must open and say *Cloth: … vertices* while it runs, and the sheet must fall, fold over the product and stop by itself. Note how long it took to settle (the bar's simulated time and the wall clock). *Undo* once must remove the sheet and its recording together.
167. [ ] **Fabrics.** Select the sheet and, in *Physics*, change *Fabric* to *Silk*, then *Denim* and then *Thick leather*, pressing *Start* after each (and *Reset* in between): silk must fold into many small wrinkles, denim must hang in soft rounded folds (not in flat panels with sharp creases, like paper), thick leather into a few broad folds. Change *Weight*, *Stiffness* and *Thickness* and check that each is one undo step.
168. [ ] **Sharp edges stay under the cloth.** With *Silk* over the example, render in *Full* close up on the cap: its rim must not show through the cloth anywhere; do the same with a box under the sheet, looking at its edges and corners.
169. [ ] **In *Fast* and in *Full*.** After a drape, the cloth must look the same in *Fast* and in a render in *Full* (the same folds), and scrubbing the timeline back must show the sheet falling.
170. [ ] **Anchors and wind.** On a vertical plane with the role *Cloth* and *Anchors ▸ Top edge*, add an *Ambient* effect with wind and *Start*: the top edge must stay put and the cloth must flutter downwind.
171. [ ] **What to record when reporting.** The renders of 167 (the three fabrics), 168 and 169, the times of 166, and if something fails, the message verbatim and the `<data>\logs\` folder.

For the physics of each part in one place (U16).

190. [ ] **One place.** Select the example bottle's *Body*: under the material's name a line must say *Physics: Static · gets wet as …*; a click on it must open the *Physics* section and bring it into view. The section must show *Motion* (the role, a line under it that says what the role does) and *Weather* (*Gets wet*, *Gets dust and snow*, *Surface* and a line *Drops start to run at about … mm across on a vertical face*). Switch the role to *Dynamic*: *Density*, the mass note and *Drop* must appear; back to *Static*, they must go and *Friction* and *Bounciness* stay.
191. [ ] **The way to an effect.** With no ambient effect, *Weather* must say that nothing leaves rain, dust or snow on the parts, with *Open Ambient*. Add *Rain* and select the *Body* again: the button must say *Edit Rain* and take you to the rain in *Scene ▸ Ambient*, with *On the parts* right after *Shape*; its tooltip must end with *Each part chooses in Physics ▸ Weather*.
192. [ ] **A part kept dry.** With *Rain* and *On the parts* on, select the *Cap*, switch *Gets wet* off and open the physics bar: it must say *Start simulates: rain on … parts (1 stays dry)*. Click *Start* and pause after a few seconds: in *Fast* and in a render in *Full*, the cap must have no drops and no wet look, and the collar under it must be as sheltered as before.
193. [ ] **Mixed and one undo.** Select the *Cap* and the *Body* together: *Gets wet* must show its knob in the middle (mixed); a click must switch it on for both, and one *Undo* must bring the mix back. Select the whole bottle and set *Surface* to *Water-repellent*: the line must say about 1.9 mm, and after a *Start* in the rain the drops must run off the bottle sooner than with *From the material*. Save the project, open it again: the choices must still be there.
194. [ ] **What to record when reporting.** A screenshot of the *Physics* section of 190, of the physics bar of 192 and a render of 192 in *Full*. If something fails, the message verbatim and the `<data>\logs\` folder.

## v0.1.22

**The checklists of v0.1.2 to v0.1.21 still apply in full** (points 1 to 151). In addition:

152. [ ] **Drops that grow and run.** Put a part with a steep face (or the example bottle) under *Rain* with *On the parts* and click *Start*. Small drops must stay where they land and grow; once one is large enough it must run down, taking the drops in its way and leaving a clean path, and get longer as it speeds up.
153. [ ] **Shapes in *Fast* and in *Full*.** Pause while a drop runs: in *Fast* and in a render in *Full* it must look stretched along its path, with a rounder head and a thinner tail, and the drops on a tilted face must lean downhill. Just after two drops touch, they must show a narrow neck for a moment.
154. [ ] **Hanging and dripping.** Under the lower edge of a part (or under a face that looks down), a drop must hang, grow and then let go of a single drop, leaving a smaller one behind that grows again.
155. [ ] **What to record when reporting.** A screenshot of 153 in *Fast* and the render in *Full*. If something fails, the message verbatim and the `<data>\logs\` folder.

For the AI model through an API (X7). They need an account with an image-to-image service and a key you can revoke; any of them costs that service's price per call.

156. [ ] **Local stays local.** With *Settings ▸ AI post-processing ▸ Model by API ▸ Run the model* at *On this computer*, a render with AI must behave as before (the local model, nothing sent anywhere).
157. [ ] **The key stays here.** Choose *Through an API* and a preset (or the generic endpoint), paste the key and *Save key*: the row must show only `••••` and its last four characters. Open `<data>\ai\api-keys.json`: the key is there, and it must not be in `<data>\settings.json`, in a saved `.repack` or in `<data>\logs\`.
158. [ ] **Asked first.** In the render window, turn *AI post-processing* on: the question *Send renders to <host>?* must appear under the switch before anything is sent. *Not now* must leave it off.
159. [ ] **Through the guard.** *Allow and send*, then a 1024 × 1024 render: the result must open with *Render \| AI* and the guard's line, and the history must keep both images. Note the time and the number of calls (the service's dashboard).
160. [ ] **Failures.** Remove the key on the service's side (or paste a wrong one) and render again: the message must say the service refused the key, after one try, and the engine image must be kept. Unplug the network: it must say the service could not be reached, after the tries of *Tries of a call*.
161. [ ] **What to record when reporting.** The service and preset used, the two images of 159 and the report line, the messages of 160 verbatim, and the `<data>\logs\` folder (it must not contain the key).

## v0.1.21

**The checklists of v0.1.2 to v0.1.20 still apply in full** (points 1 to 145). In addition:

146. [ ] **Update.** From 0.1.20, *Settings ▸ Updates ▸ Install and restart*: it must open 0.1.21.
147. [ ] **Visible shape.** In *Ambient*, with an effect: the *Shape* must be among the usual controls, without opening *Advanced*.
148. [ ] **Rain on the parts.** Set *Rain* with *On the parts* and click *Start* on the physics bar. After a few seconds, settled drops must be visible, some sliding, and what is wet darker. *Undo* must remove the recording in one go.
149. [ ] **Snow or dust.** Try the same with *Snow*: it must pile up on top and not on the steeply inclined faces.
150. [ ] **Glass from the scene.** With *Rain* and wind towards the camera, in *Camera ▸ Lens ▸ Filters ▸ Front glass* choose *Drops and dust ▸ From the scene* and click *Start*. Use a 35 mm at f/11. In *Fast* and in a render in *Full* drops must be visible on the glass.
151. [ ] **What to record when reporting.** A render of 148 and another of 150. If something fails, the message verbatim and the `<data>\logs\` folder.

## v0.1.20

**The checklists of v0.1.2 to v0.1.19 still apply in full** (points 1 to 138). In addition:

139. [ ] **Update.** From 0.1.19, *Settings ▸ Updates ▸ Install and restart*: it must open 0.1.20.
140. [ ] **Wood in *Fast*.** Put a knotty pine from the catalogue on a part: in *Fast* the rings and knots must be visible, and in *Full* the knots must be in the same place.
141. [ ] **Fabric in *Fast*.** Put a canvas or a knit on a part: in *Fast* the weave must be visible. A cotton must look smooth, as before.
142. [ ] **Drops.** In *Ambient*, choose *Water drops* and make a render in *Full*: drops with their tip must be visible, transparent.
143. [ ] **Mix.** In *Ambient ▸ Advanced ▸ Shape*, choose *Mix* and move the weights: in *Fast* points, flakes, streaks and drops must be visible together.
144. [ ] **Front glass.** In *Camera ▸ Lens ▸ Filters*, switch on the glass with drops and dust. With a 35 mm at f/11, the render in *Full* must show drops. Switch it off: the image must be as before.
145. [ ] **What to record when reporting.** A screenshot of point 140, the render from 142 and the one from 144. If something fails, the message verbatim and the `<data>\logs\` folder.

## v0.1.19

**The checklists of v0.1.2 to v0.1.18 still apply in full** (points 1 to 131). In addition:

132. [ ] **Update.** From 0.1.18, *Settings ▸ Updates ▸ Install and restart*: it must open 0.1.19.
133. [ ] **Focal length.** Switch on *Keep the size of what is in focus* and change the focal length from 50 to 85 mm with the arrows: the product in focus must keep the same size and the perspective must change. Switch it off and repeat: it must grow. *Undo* must go back step by step.
134. [ ] **Lens editor.** With a traced lens, *Edit elements…*: add an element, turn another one and click *Apply to the camera*. Make a render in *Full*. The catalogue lens, chosen again in the list, must be as always.
135. [ ] **A lens that is not valid.** In the editor, set a negative air gap: it must say which element fails and not allow applying.
136. [ ] **Wood with nodes.** Put an oak on a part and switch it to *Nodes*: the render in *Full* must look the same as before, and in *Fast* the rings must be visible.
137. [ ] **A batch that travels.** With two saved studios, create a batch over *All studios* and save the project. Open it in another copy of the portable build, with an empty library: the batch must render in its studios and the queue must offer *Add to my library*.
138. [ ] **What to record when reporting.** The render from point 134, a screenshot of 136 and whether 137 rendered. If something fails, the message verbatim and the `<data>\logs\` folder.

## v0.1.18

**The checklists of v0.1.2 to v0.1.17 still apply in full** (points 1 to 124). In addition:

125. [ ] **Update.** From 0.1.17, *Settings ▸ Updates ▸ Install and restart*: it must open 0.1.18. On start-up, the viewport must be in *Fast* and not rendering.
126. [ ] **Pixel-exact focus.** With the bottle, at 135 mm and f/1.4, *Focus with a click* on the label, near an edge of the frame. Make a render in *Full*: the clicked point must come out sharp. Also try with a traced lens.
127. [ ] **Point and Object.** Set the focus to *Point* and orbit the camera: the point must stay sharp. Set *Object* on the cap and move it: the focus must follow it. Move the slider: the camera must switch to *Distance*.
128. [ ] **Lenses.** Switch to *Traced lens*: the bokeh and *Advanced optics* must not appear, and *More options* must contain tilt. Go back to the simple one: the bokeh must be as you left it.
129. [ ] **Through two points.** In the tilt, *Through two points…* on the cap and the base: in the render, both must come out sharp.
130. [ ] **AI.** In *Settings ▸ AI post-processing*, the intervention must show 50, unless it had been changed before. Make a render with AI and compare it with one from 0.1.17.
131. [ ] **What to record when reporting.** The render from point 126, the one from 129 and the one from 130. If something fails, the message verbatim and the `<data>\logs\` folder.

## v0.1.17

**The checklists of v0.1.2 to v0.1.16 still apply in full** (points 1 to 117). In addition:

118. [ ] **Update.** From 0.1.16, *Settings ▸ Updates ▸ Install and restart*: it must open 0.1.17.
119. [ ] **Nothing cut off.** *Settings ▸ Preferences*: the *Downloads* and *Choose folder…* buttons must read in full. In the render window, with a batch, the summary at the foot must read in full.
120. [ ] **Sets and Lights.** In the *Light* section, switch between *Sets* and *Lights* and try a filter of each group. With lights already placed, choose another setup and try *Hide*: the previous lights must stay switched off in the *Lights* list. Undo must return to how it was. Change the thumbnail size with the header button.
121. [ ] **Arrows.** On a numeric field, for example the *Focal length*, press ▲ once and then hold it down: it must repeat. *Undo* must remove each press in one go.
122. [ ] **Batch with passes.** With two cameras and two saved studios: *Render… ▸ Image*, *All cameras*, *All studios*, the *Alpha* and *Depth* passes, and *ZIP*. A single ZIP must download with four images and their passes.
123. [ ] **Interiors.** With the *Interior* type, tilt the camera: the walls must stay straight. Try *Panorama 360°* and *Plan*, and make a render of each in *Full*.
124. [ ] **What to record when reporting.** Screenshots of points 120 and 123 and the ZIP from 122 (or what it contained). If something fails, the message verbatim and the `<data>\logs\` folder.

## v0.1.16

**The checklists of v0.1.2 to v0.1.15 still apply in full** (points 1 to 111). In addition:

112. [ ] **Update.** From 0.1.15, *Settings ▸ Updates ▸ Install and restart*: it must open 0.1.16.
113. [ ] **Video.** With the bottle and a 4 s turn, *Render… ▸ Animation ▸ Video*. See which formats appear enabled (on Windows, MP4 H.264 should be) and make a short render in MP4 and another in WebM. Both must open in the Windows player or in the browser, with the expected duration and turn.
114. [ ] **Fade and cameras.** A *Fade* animation on the lid, and two cameras on the camera track with *Fade to black* between them. On playback and in the video, the lid must disappear and the cut must go through black.
115. [ ] **Own curve.** On an animation, *Curve ▸ Custom*: drag a handle and play. The motion must follow the curve, and undo must return the previous curve.
116. [ ] **Keyboard.** Open the palette (`Ctrl K`) and press Tab several times: focus must not leave it. Escape closes it.
117. [ ] **What to record when reporting.** The two videos from point 113 (or which formats appeared enabled) and, if something fails, the message verbatim and the `<data>\logs\` folder.

## v0.1.15

**The checklists of v0.1.2 to v0.1.14 still apply in full** (points 1 to 106). In addition:

107. [ ] **Update.** From 0.1.14, *Settings ▸ Updates ▸ Install and restart*: it must open 0.1.15.
108. [ ] **Interior type.** In *Product*, change the type to *Interior*: the light changes to sun and sky and the camera to 28 mm. Go back to *Product*: everything must be as it was. Also try undo.
109. [ ] **Interior recipes.** In the *Light* section of the inspector, *Interior* style: apply *Morning window* and *Night lamps* and make a render of each in *Full*.
110. [ ] **Engine Doctor.** Open the Doctor (the dot on the left of the status bar): the *Engine* and *SIMD* rows must say how many threads it uses and whether it runs with SIMD. Set a budget of 5 s with many samples: it must warn, and *Fix* must raise the time.
111. [ ] **What to record when reporting.** Screenshots of the renders from point 109 and of the Doctor from point 110 and, if something fails, the message verbatim and the `<data>\logs\` folder.

## v0.1.14

**The checklists of v0.1.2 to v0.1.13 still apply in full** (points 1 to 101). In addition:

102. [ ] **Update.** From 0.1.13, *Settings ▸ Updates ▸ Install and restart*: it must open 0.1.14.
103. [ ] **Section.** With the bottle, switch on **Section** in the *Scene* inspector. Then *Cut across ▸ X* and *Click on the part*. In *Fast* and in *Full* the bottle must look cut, with the cap in the material’s colour and the floor whole. Try *Flip side* and undo.
104. [ ] **Animated section.** A **Section** move on the Environment in the timeline: when played, the cut must travel along the part.
105. [ ] **IES light.** *+ Add light ▸ IES…* with a manufacturer’s `.ies` file (type C). The inspector must show its polar plot, and the floor, in *Full*, the patch of light with its shape. Save the project, close it and open it: the light must remain the same.
106. [ ] **What to record when reporting.** Screenshots of points 103 to 105 and, if something fails, the message verbatim and the `<data>\logs\` folder. If an `.ies` does not open, record the file.

## v0.1.13

**The checklists of v0.1.2 to v0.1.12 still apply in full** (points 1 to 98). In addition:

99. [ ] **Update.** From 0.1.12, *Settings ▸ Updates ▸ Install and restart*: it must open 0.1.13.
100. [ ] **Finish by noise.** The glass bottle at 1280 × 720, *Finish by ▸ Noise* at 1 % and a cap of 1024 samples: it must finish before reaching the cap, with a clean background. Record: the time, and compare it with the same render by samples, using the average the meter reported.
101. [ ] **What to record when reporting.** The two images from point 100 with their timings and, if something fails, the message verbatim and the `<data>\logs\` folder.

## v0.1.12

**The checklists of v0.1.2 to v0.1.11 still apply in full** (points 1 to 94). In addition:

95. [ ] **Update.** From 0.1.11, *Settings ▸ Updates ▸ Install and restart*: it must open 0.1.12.
96. [ ] **Nodes in Full.** *Nodes…* in the body’s inspector, *Examples ▸ Marble*, and switch to *Full*: the bottle must show the marble in the same place as in *Fast*. Also try *Checks* and *Glazed ceramic*.
97. [ ] **A graph of your own.** A *Noise* connected to *Base colour* and to *Roughness* with a *Colour ramp*: change the noise scale and check that *Full* follows it.
98. [ ] **What to record when reporting.** Screenshots of points 96 and 97 in *Full* and, if something fails, the message verbatim and the `<data>\logs\` folder.

## v0.1.11

**The checklists of v0.1.2 to v0.1.10 still apply in full** (points 1 to 90). In addition:

91. [ ] **Update.** From 0.1.10, *Settings ▸ Updates ▸ Install and restart*: it must open 0.1.11.
92. [ ] **Dust against the light.** *Scene ▸ Ambient ▸ Add ▸ Dust motes* with a light behind the bottle, in *Full*: the motes must shine inside the beam.
93. [ ] **Rain.** *Ambient ▸ Rain* with a side light: the bottle and the floor must not fill with dots. Record: how long a render with rain takes compared with the same one without it.
94. [ ] **What to record when reporting.** Screenshots of points 92 and 93, the timing from 93 and, if something fails, the message verbatim and the `<data>\logs\` folder.

## v0.1.10

**The checklists of v0.1.2 to v0.1.9 still apply in full** (points 1 to 85). In addition:

86. [ ] **Update.** From 0.1.9, *Settings ▸ Updates ▸ Install and restart*: it must open 0.1.10 (it is the first two-digit version: check that it sees it as newer).
87. [ ] **A glTF with textures in Full.** Import a `.glb` with maps and switch to *Full*: the textures must show in the same place as in *Fast*.
88. [ ] **Mapping.** On a box with a checker texture, change *Projection* to *Box*, then *Cylindrical*, and change the size and the offset: in *Full* the texture must move the same as in *Fast*.
89. [ ] **Label.** *Add label…* with a PNG with alpha on the bottle and a final render: the label must come out in its place, with its edge.
90. [ ] **What to record when reporting.** Screenshots of points 87 to 89 in *Full* and, if something fails, the message verbatim and the `<data>\logs\` folder.

## v0.1.9

**The checklists of v0.1.2 to v0.1.8 still apply in full** (points 1 to 82). In addition:

83. [ ] **Update.** From 0.1.8, *Settings ▸ Updates ▸ Install and restart*: it must open 0.1.9.
84. [ ] **The live view.** Put two 1280 × 720 renders with 256 samples in the queue and click the row of the one being made: its image must open and clean up pass by pass, with the samples going up. Click the row of the one waiting: it must say it has not started yet. Leave the first one’s open until it finishes: it must move to its result by itself.
85. [ ] **What to record when reporting.** A screenshot from point 84 with the view open, the time of the same render with the view open and closed and, if something fails, the message verbatim and the `<data>\logs\` folder.

## v0.1.8

**The checklists of v0.1.2 to v0.1.7 still apply in full** (points 1 to 79). In addition:

80. [ ] **Update.** From 0.1.7, *Settings ▸ Updates ▸ Install and restart*: it must open 0.1.8.
81. [ ] **The lens window.** *Camera ▸ Lens ▸ Traced lens*, open the list and rest the pointer on *Double-Gauss normal* and then on *Fisheye 180°*: each must show its cross-section and its numbers; choose one and check that the section says the same. Rest the pointer on the *Swirl* chip.
82. [ ] **What to record when reporting.** A screenshot from point 81 and, if something fails, the message verbatim and the `<data>\logs\` folder.

## v0.1.7

**The checklists of v0.1.2 to v0.1.6 still apply in full** (points 1 to 64). In addition:

**Update from the app** (first: it is the first real update)

65. [ ] **From 0.1.6 to 0.1.7.** With 0.1.6 installed, open *Settings ▸ Updates*: it must see 0.1.7, and *Install and restart* must download it, check its sum, close and reopen with 0.1.7 (the *Updated* notice in the status bar; *Settings ▸ About* must say 0.1.7). Also try from the portable 0.1.6.

**Wood, fabric and bevel** (in *Full*)

66. [ ] **Wood.** Apply *Oak* and then *Pine* to a box of about 20 cm: the rings and pores must be visible at their real size, and on the pine its knots; in *Fast*, the average colour with the knots darkened.
67. [ ] **Fabric.** Apply *Denim* to the box and bring the camera closer at a 100 mm focal length until the face fills the image: the diagonal twill must be visible, in indigo.
68. [ ] **Bevel.** A box with sharp edges with *Edge bevel* at 0 and at 2 mm: at 2 mm, the edges must catch a sliver of light.

**Light, media and dispersion**

69. [ ] **Milk and wax.** *Milk* and then *Wax* on the bottle: they must look translucent, with light entering through the edge. Record: how long a 256-sample render with milk takes compared with the same one with *Glass*.
70. [ ] **Perfume crystal.** The bottle with *Perfume crystal* and *Caustics ▸ On*: colour fringes must be visible on the edges and in the caustic on the floor; with *Abbe number* at 0, they must not.
71. [ ] **Filters.** *Camera ▸ Filters ▸ Add filter ▸ Star* (6 points, strength 1) with a small light inside the frame: in *Full* the star must appear; with *Black diffusion* the image must soften the lights without veiling the shadows.
72. [ ] **Thumbnails.** *Lights ▸ Sets*: the thumbnails of *Long strip and black edge*, *Black on black* and *Warm-cool cinema* must have no stray dots.

**Traced lens**

73. [ ] **Choosing a lens.** *Camera ▸ Lens ▸ Traced lens*, character *Wide* and then *Swirl*, with the bottle and some small lights behind it: in *Full* the wide angle’s distortion must curve the floor lines and *Swirl* must give spiral bokeh at the edges. The section must show the lens cross-section with its elements and its numbers.
74. [ ] **Click with a fisheye.** With the *Fisheye 180°* in *Fast*, click on a part near the edge: the one under the cursor must be selected.

**Fixes from the bug report**

75. [ ] **Focus with a click.** *Focus with a click* and a click on the cap: *Focus distance* must stay at the cap’s value and *Undo* must say *Undo: Focus with a click*. Type another distance and click in the scene: it must not change.
76. [ ] **`.repack`.** *Save as…*: the file must end in `.repack`. Open it, and also open an earlier `.repack.json`.
77. [ ] **Fabric in nodes.** *Denim* on the box and *Nodes…*: the box’s colour must not change.
78. [ ] **The AI’s attempts.** A render with AI in the queue: the row must say *attempt 1 of 4* and, if it repeats, the reason.
79. [ ] **What to record when reporting.** The screenshots from points 65, 66, 67, 70, 71 and 73, the timing from point 69 and, if something fails, the message verbatim and the `<data>\logs\` folder. **If the AI gets stuck in attempts**, record the file `<data>\logs\repackshot.log` from that run; and **if the denoise washes out lights or colours**, record that scene saved (`.repack`) with a render with and without it.

## v0.1.6

**The checklists of v0.1.2 to v0.1.5 still apply in full** (points 1 to 51). In addition:

**Update from the app** (first: it is how the next version arrives)

52. [ ] **Install and restart.** With 0.1.5 installed, open *Settings ▸ Updates*: it must see 0.1.6, and *Install and restart* must download it, check the sum, close and reopen with 0.1.6 (the *Updated* notice in the status bar). Also try from the portable 0.1.5. With an unsaved project, it must ask *Save · Save as… · Don’t save*.

**Textures, labels and nodes**

53. [ ] **A glTF with textures.** Import a `.glb` with maps: they must show in *Fast* with their UVs; the import sheet must say how many images were saved. Save and open the project: the same images.
54. [ ] **A label.** *Add label…* with a PNG with alpha, click on the bottle and drag: the label must lie flat on the surface with that width. Undo removes it.
55. [ ] **The node editor.** *Nodes…* in the body’s inspector, *Examples ▸ Marble*: each node’s sphere and the bottle in *Fast* must show the marble. Go back to *Simple*: it must ask before losing the graph.

**Camera and output**

56. [ ] **Bokeh.** *Camera ▸ Bokeh ▸ Curved polygon* with the aperture open (f/1.4) and an out-of-focus point of light in *Full*: the bokeh shape must be the one in the thumbnail. Check *Aspect ratio ▸ 16:9*: the viewport frame and the render window must follow it.
57. [ ] **TIFF and RAW.** A render in 16-bit TIFF with a transparent background and another in RAW (DNG): open both in a photo editor (the DNG in one that reads linear DNGs). Record: a screenshot of each.

**Plugins**

58. [ ] **Install the film plugin.** *Settings ▸ Plugins ▸ aintfilm · film simulation ▸ Install*: it must download `film-0.1.0.rpk` from this release, ask for the activation key (obtained separately) and end up installed with its logo and its closed licence. Then, in the render window, after the AI, the recipe carousel with the bottle and lamp thumbnails, the *Type / ISO / Group* filters and the slider; apply a recipe to a render. Record: the resulting image. Try a short animation with *Apply to render jobs*: the grain must change from frame to frame.

**Physics and ambient**

59. [ ] **Drop.** Raise the bottle 10 cm, right click ▸ *Drop*: it must fall, bounce little and stop by itself; the physics bar must say *Stopped · all at rest* and in *Animation* the *Simulation* clip must appear. Undo returns it to the top. *Pause* halfway must freeze the image and *Resume* continue.
60. [ ] **Ambient.** *Scene ▸ Ambient ▸ Add ▸ Dust motes* and then *Rain*: in *Fast* the particles must be visible; in *Full* the rain must come out as streaks. Record: how much longer a render takes with rain than without it.

**Noise, edges and exploded views**

61. [ ] **Live denoising.** In *Full*, click *Denoise* next to *Fast · Full*: the image must clean up at once and keep refreshing; lower *Strength* to 50 % in the render window and look at the difference in a final render.
62. [ ] **Edge smoothing.** *Settings ▸ Render engine ▸ Edge smoothing ▸ Fine + edges ×2*: the meter must say *Filter · Fine + edges ×2*; a final render with *None* against *Fine* on an edge of the cap, cropped at 400 %.
63. [ ] **A radial exploded view.** *Animate ▸ Exploded view* of the whole model, *Radial*, with the cap as an exception and smoothness at 70 %: the timeline must show the bar, the tree of what is animated and the track in the viewport; reversed it must assemble.
64. [ ] **What to record when reporting.** The screenshots from points 52, 55, 58, 59 and 62, the timings from points 60 and 61, and, if something fails, the message verbatim and the `<data>\logs\` folder.

## Plugin installation (v0.1.6 plugin publishing)

These points complement point 58 and are numbered P1 to P6 so they do not collide with the global numbering.

P1. [ ] *Settings ▸ Plugins ▸ aintfilm · film simulation ▸ Install*: it downloads, asks for the key, a mistyped key is reported, the right one installs it; its logo appears and its licence and notices open.
P2. [ ] Close and open the application: it is still installed.
P3. [ ] Before rendering, render window ▸ *Plugins*: the preview is the plugin’s test scene; the recipe carousel fills with images (once: when reopened, all are there); the wheel scrolls it sideways and the arrows choose.
P4. [ ] A render, and in the render window the *Plugins* section: the preview with a recipe (*CN-01*), the plugin line and the time; *Apply* leaves a new result with its provenance and its `_aintfilm-film.png` file.
P5. [ ] *Apply to render jobs* and a short animation: each frame has its `_aintfilm-film.png` and its grain changes from one to the next.
P6. [ ] *Remove*: it is deleted, and the project keeps its settings.

## v0.1.5

**The checklists of v0.1.2, v0.1.3 and v0.1.4 still apply in full** (points 1 to 39 of v0.1.2, v0.1.3 and v0.1.4; above all, 25 to 32, **the first AI image**). In addition:

**Installer and first start**

40. [ ] **The *AI models* step of the installer.** Install with the `-setup.exe`. When a model is ticked, *the runtime* must tick by itself (with a graphics card, the Vulkan one), and it can be unticked. Check whether the new row fits well with the six model rows and take a screenshot of it.
41. [ ] **The first start.** It must begin downloading the runtime and the chosen models (*Settings ▸ AI post-processing* shows the progress). Afterwards the **guided tour** must appear: go through all of it with *Next* or with the arrow keys, and check that each step shows what it says. Close the app and open it: it must not appear again. *Help ▸ Guided tour* launches it again, and *Skip tour* and `Esc` close it.
42. [ ] **The runtime notice.** If you can, remove the runtime from *Settings ▸ AI post-processing ▸ Runtime* with a model downloaded. The AI section of the render window and *Settings* must warn with *Install*, and the status bar must say it once.

**Own prompt, variants and system prompt** (with the same model as in point 27)

43. [ ] **The system prompt.** In *Settings ▸ AI post-processing ▸ System prompt* the default text must be there, in English. Change it, close and open the app (it must still be changed) and click *Restore default*.
44. [ ] **A render with own prompt and 3 variants.** 1024 × 1024 with *AI post-processing* on, *Own prompt*: `late afternoon light, warm mood`, and *Variants*: 3. The queue must say *AI · variant 2 of 3 · tile…*. The result must have 3 AI images in the strip, each with its report. Try *Save all* and record the timings: the engine, the first variant and the other two.

**Own lights and the viewport**

45. [ ] **A spot.** *Lights ▸ Add light ▸ Spot*, *Aim at ▸ A part…* and choose the label. Set the *Cone* to 9° and switch off the setup’s lights. In *Fast* the circle of light must be visible on the label; in *Full* it must clean up in a minute or less.
46. [ ] **Moving it in the viewport.** With the *Lights* tab open, the outlines of the lights (dashed) and that of the chosen spot, continuous, must be visible. Move it with the gizmo and with the handle of its target, and check that *Undo* undoes each gesture in one go. In the *Parts* tab no outline must be visible.
47. [ ] **Look through.** `Ctrl ⇧ L` with the spot chosen: orbiting, panning and zooming must move the spot, which keeps aiming at where you look, and `Esc` must return to your camera. Do the same with a saved camera.
48. [ ] **Save setup as….** Save the setup with the spot and apply it to another type of product: the spot must still be there, aiming at the same thing.

**Caustics and denoising**

49. [ ] **Caustics.** Give the body of the bottle a glass material (or open a glass product of your own) and light it with a spot or a small area. With *Caustics* at *Automatic*, in *Full* light must enter the shadow through the glass, with no stray dots. Compare with *Off* and record the time of a final render with and without them.
50. [ ] **Denoising.** A final render of 16 samples with *Denoise* at *Both* and *Also save without denoise*: two images must be saved. The clean one must not blend the edges of different parts or materials. In the *Full* viewport, *Denoise* must turn it on and off.
51. [ ] **What to record when reporting.** The screenshots from points 40, 45, 49 and 50, the timings from points 44 and 49, and, if something fails, the message verbatim and the `<data>\logs\` folder.

## v0.1.4

**The v0.1.2 and v0.1.3 checklists still apply in full** (the 22 points of v0.1.2 and points 23 and 24 of v0.1.3: own window, closing, dialogs, data that survives a restart, Full for 5 minutes, queue, dragging materials, box selection, glass and HDR, and the graphics cards). In addition:

**The first AI image** (make it on the PC with the best graphics card available)

25. [ ] **Requirements.** Windows 10 or 11 x64, an up-to-date graphics card driver (it brings Vulkan) and the **Microsoft Visual C++ 2015–2022 (x64)** environment. If it is missing, *Settings ▸ AI post-processing ▸ Runtime* says so: click *Install Microsoft Visual C++ runtime…* (it opens Microsoft’s page), install the x64 package and click *Check again*.
26. [ ] **The Vulkan runtime.** In that same row, click *Download* (with a card, the rule picks Vulkan). It must end at *Installed · stable-diffusion.cpp version …, commit d637cfb* and say *runs on* followed by the name of your card. If it says CPU although there is a card, note it.
27. [ ] **The model.** In *Settings ▸ AI post-processing ▸ Models*, download **Z-Image-Turbo · Q4** (≈ 6.5 GB) and click *Use*. On a modest machine or one without a card, **Stable Diffusion 1.5 + ControlNet tile/depth · fp16** (≈ 3.6 GB).
28. [ ] **A final 1024² render with AI.** Open the sample project (or one of your own) and the render window: 1024 × 1024, 16-bit PNG. Switch on *AI post-processing* with the default values and click *Render*. The queue must say *AI · loading the model* and then *AI · tile 1 of 1* (and *· attempt 2* if the guard asked to repeat). When it finishes, the result must have two images.
29. [ ] **Record the timings.** The engine render; the AI the first time (it loads the model); and the AI a second time in a row (already loaded). The viewer’s detail line carries the model, Vulkan, the seed and the time.
30. [ ] **Record the guard’s report.** In the results viewer, the *Checked: …* line and, if it appears, *The AI was limited to N %* or the sentence of the rejection (the numbers appear on hover). Compare with the *Render | AI* divider: has anything changed that should not have, such as shapes, text, a material’s colour or the focus?
31. [ ] **Intervention 0.** Repeat the render with *Intervention* at 0: the `…_AI.png` must be identical, byte for byte, to the engine’s (compare the sums with `Get-FileHash`), and the runtime must not start (the *Settings* row does not say *loaded:*).
32. [ ] **What to record when reporting.** The two images (`…_0001.png` and `…_0001_AI.png`); the result’s entry in `<data>\results\index.json` (it carries the full report, `ai.report`); the `<data>\logs\` folder; a screenshot of the *Runtime* row; the graphics card and its memory (*Settings ▸ AI post-processing ▸ This computer*); the timings from point 29; and, if something fails, the message verbatim.

**Physical sky**

33. [ ] **Physical versus Classic.** In *Environment*, choose *Sky* and keep the camera still. With *Sun elevation* at about 60–70° (noon) switch *Model* between *Physical* and *Classic*: both must look like a believable daytime sky; note what difference you see (colour of the zenith, of the horizon, of the haze). Repeat with the sun at about 3–5° (dawn): the physical one must give a believable sky, although with some pattern near the horizon (it is the known limitation). Also try *Haze* from 1 to 10. Open a 0.1.2 project that used *Sky*: it now opens with the physical one.

**Primitives**

34. [ ] **Base under a product.** With a product in the scene, *Add ▸ Primitive ▸ Box*, and then a *Pedestal*: each base must be born under the product, 40 % wider than its footprint, with the product resting on top. A single *Undo* must remove the base and lower the product.
35. [ ] **Infinity sweep.** *Add ▸ Primitive ▸ Infinity sweep*: it must be born facing the camera and fill the whole frame, with the wall behind the product and the back lights. Switch to *Full*: the backlight must still be visible, without the wall blocking it. Orbit the camera and click *Fit to camera* in the inspector’s *Primitive* section: it must fill the frame again.
36. [ ] **Editing the dimensions.** In the *Primitive* section of a box, change width, depth, height and bevel: the part must regenerate live and stay resting on the floor. Dragging a value must leave a single undo entry. *Convert to mesh* must freeze the dimensions.
37. [ ] **Faces.** With the *Faces* level, a click on the box’s lid must pick the whole lid; assign it another material from the catalogue (only it changes). Save the project, close it and open it: the primitives must come back with the same dimensions.

**Scale**

38. [ ] **The Scale tool.** Select a part and press `S` (or choose *Scale* next to *Move*). Drag a cube to scale along its axis and the central point for all three; with `Shift` it goes in 10 % steps. Each drag must leave a single undo entry. Switch between local and global axes and check that each cube’s axis changes with them.
39. [ ] **Right click ▸ Scale….** On a part in the viewport and on a tree row: the inline panel must offer *Uniform* (%), *Per axis* (X, Y, Z in %) and *Custom* (mm of width, depth and height, with *Keep proportions*). *Apply* scales the selection at the current level, around its pivot; *Reset scale* returns it to 100 %.

## v0.1.3

**The v0.1.2 checklist still applies in full** (its 22 points: own window, closing, dialogs, data that survives a restart, Full for 5 minutes, queue, dragging materials, box selection, glass and HDR, runtime). In addition:

23. [ ] **The graphics cards, on every PC.** In *Settings ▸ AI post-processing ▸ This computer*, the *Graphics card* row must carry the name of the machine’s real card and *Dedicated video memory* its figure (for example “8 GB”); it must not say “No graphics card found”. With *Model in use ▸ Device* set to *GPU*, the *GPU* row lists each card with its memory (for example “NVIDIA GeForce … · 8 GB”), and on a laptop with an integrated and a dedicated card both must appear and be selectable. With a card of 4 GB or more, *Runtime ▸ Run on ▸ Automatic* must say “Vulkan, because a graphics card to use was found”. Try it on every PC available, and with *Detect again* if needed.
24. [ ] **If they are not listed, attach the log.** If the row still shows no cards, or says “The graphics cards could not be read: see the logs”, close Repackshot and record `logs\repackshot.log` from the data folder (in the portable build, `data\logs\repackshot.log` next to the program; installed, `%LOCALAPPDATA%\Repackshot\logs\repackshot.log`; *Settings ▸ Desktop ▸ Logs* opens the folder), together with the graphics card model the PC is known to have. The lines starting with `hardware:` are enough.

## v0.1.2

Mark the points as you go. If something fails, note which point and when it happened, and see the last section.

**Start-up and window**

1. [ ] **Install or start.** Install with `…-setup.exe` (or unzip the archive and run `repackshot.exe`). Repackshot must open with the sample studio, in its own window, with no address bar or tabs. *Settings ▸ Desktop ▸ Window drawn by* must say *Repackshot’s own window (WebView2 …)*; if it says *Microsoft Edge app window*, note the reason it gives.
2. [ ] **Own window.** Check three things: the title bar says *Repackshot — project name* and not the title of a web page; the header shows the logo with a downward arrow instead of the three bars; and with the dark theme (*Settings ▸ General ▸ Theme*) the title bar is dark too.
3. [ ] **Taskbar.** The icon is Repackshot’s (black and white), not Edge’s. Pin the app to the taskbar, close it and reopen it from the pinned icon: no second icon should appear; the window must group with the pinned one.
4. [ ] **Closing with unsaved changes, with the X.** Move a part and click the window’s X. Repackshot’s prompt with *Save · Don’t save · Cancel* must appear inside the window, and never Edge’s prompt (“Do you want to leave the application?”). *Cancel* leaves you where you were.
5. [ ] **Closing with `Alt F4` and from the taskbar.** Repeat step 4 with `Alt F4`, and with right click on the taskbar icon ▸ *Close window*. The same Repackshot prompt must appear. With no unsaved changes, the window closes without asking.
6. [ ] **No browser behaviour.** Right click in the viewport and in a panel: no browser menu must appear. Select text in a panel: Edge’s mini menu (copy, search, “More”) must not appear. The page must not offer to translate. `Ctrl F`, `Ctrl P`, `Ctrl R`, `Ctrl +`, `Ctrl −` and `Ctrl` + wheel do nothing browser-like (they do not search, print, reload or change the zoom). Neither do `F5` and `F12`.
7. [ ] **Size and position.** Move the window, resize it and close it. When reopened it must appear where you left it.

**Dialogs, data and storage**

8. [ ] **Native dialogs.** Import a model (for example a STEP), save the project (`Ctrl S`) and choose an output folder in the render window (*Choose folder…*). Each dialog must appear **in front of** the Repackshot window, never hidden behind it, and must be the system one. Choosing a folder that contains system files must no longer give the 0.1.0 error. A finished render must appear as a file in the chosen folder, with no downloads bubble.
9. [ ] **Settings, library and results survive a restart.** Change a setting (language or theme), save a material of your own in the library and make a small render. Close Repackshot completely and reopen it: the setting, the material and the render (in the results history) must still be there.
10. [ ] **Settings ▸ AI post-processing ▸ This computer.** The *Graphics card* row must list the real cards of the machine (name and video memory), not “not detected” or “the browser does not say”.
11. [ ] **Settings ▸ Storage.** *Data folder* must show the actual folder (`data\` next to the program in the portable build; `%LOCALAPPDATA%\Repackshot` if installed) and *Space used* a figure. The open-folder button opens it in Explorer.
12. [ ] **No overlapping texts.** Open *Settings* and go through all the sections with the Windows display scale at 100 %, 125 % and 150 % (*Windows Settings ▸ System ▸ Display ▸ Scale*, reopening Repackshot at each one). There must be no texts on top of each other and no paths spilling out of their row. Also try *Interface size* in *Settings ▸ Accessibility*.

**Viewport and render**

13. [ ] **Full for 5 minutes.** Set the viewport to *Full* and, for 5 minutes, orbit, zoom and move parts without stopping. The viewport must not freeze, the image must never be the old one with the new outline on top, and the meter must not stay at “0 samples”. If the meter says it is restarting the viewport, note the reason.
14. [ ] **From Fast to Full.** Switch several times between *Fast* and *Full* with a click in the header, even quickly. *Full* must start again and accumulate samples, and never leave “0 samples”.
15. [ ] **Render with the viewport alive.** Launch a *Render* of about 30 seconds and orbit the viewport while it runs. It must keep responding, and the meter must say *Full · sharing with Render* with the number of threads. Change *Settings ▸ Render engine ▸ While a render runs* to *Pause the viewport* and check that the viewport then stays paused.
16. [ ] **Pause and resume the queue.** Put two or three renders in the queue. *Pause* while the first one runs: the work stops and the button becomes *Resume*. Click *Resume*: the queue continues. With an empty queue, the *Start queue* button must be disabled.

**Materials and selection**

17. [ ] **Dragging a material.** Drag a catalogue thumbnail onto a part in the viewport: a ghost with the thumbnail appears, the part is outlined as you pass over it and on drop it is assigned (a single *Undo* removes it). Drag it onto a tree row: the row is highlighted with a dashed border and on drop it is assigned to it and to what hangs below it. Drop with `Alt` held: the ghost says *Copy* and the assigned material is a copy of its own. `Esc` in the middle of a drag cancels.
18. [ ] **Box selection.** With *Select*, hold `Ctrl` and drag from left to right: the box has a continuous outline and picks only what is entirely inside (window). From right to left it is dashed and also picks what it touches (crossing). `Shift` adds and `Alt` removes. Repeat it with the *Model*, *Group*, *Part* and *Faces* levels. Without `Ctrl`, the left button still orbits.
19. [ ] **Faces level in a STEP.** Import a STEP and set the level to *Faces*. One click must pick the **whole CAD face** (for example a complete lid or wall), not a single triangle. `Shift` click adds a single triangle, and *Separate by CAD faces* (part menu) splits the part into one per face.
20. [ ] **Glass, sky, HDR and background.** Assign a catalogue glass to a part and render: it must look transparent and show refraction. In *Environment*, try *Sky*. With *Load HDRI…*, load a `.hdr` and an `.exr` (rotation and intensity change the light), and with *Background image* ▸ *Load image…* load a photo. Close and reopen the saved project: the images must still be in it.

**AI post-processing, runtime only**

21. [ ] **Download the Vulkan runtime.** In *Settings ▸ AI post-processing ▸ Runtime*, leave *Run on* at *Automatic* (or choose *Vulkan*) and click to download. It must show progress, change to *Installed · version* and say *runs on* and the name of your card. If instead it says “It does not start on this computer” with a message about *a missing DLL* and *Visual C++ 2015–2022 (x64)*, that is expected without that environment: note it, install Microsoft’s environment and click again. If it says there is no `curl`, use *Install from a file…*. Remember that **no image is generated yet**: the switch in the render window says *coming soon*.

**If something fails**

22. [ ] **The logs.** The logs are in `<data>\logs\` (in the portable build, `data\logs\` next to the program; installed, `%LOCALAPPDATA%\Repackshot\logs\`), and *Settings ▸ Desktop ▸ Logs* opens the folder. Record: attach that folder when reporting a failure, together with the number of the step that failed and a sentence describing what you saw.

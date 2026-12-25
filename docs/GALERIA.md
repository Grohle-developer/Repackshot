# Screenshot gallery

The screenshots in `docs/ui/` gathered by what each version brought, to have at hand what exists and how it looks when it is time to take some to the `README.md`. There are 246 files: 244 spread by version (or unreleased) and phase, and 2 under “Orphans”.

**Where they come from.** They are made by the tools in `tools/` (the `*-check.mjs`) with headless Chromium and software rendering (SwiftShader) and, for the engine's renders, the `rt` binary (for example `rt --sheet`). They are not from a real Windows machine: what you see is the interface in Chromium on Linux, and Windows' own window (WebView2) is not captured.

**How they are ordered.**

- **Version.** The first git tag that contains the commit that added the file (`git log --diff-filter=A`). v0.1.1, v0.1.2 and v0.1.3 have no tag in the repository: the “Release v0.1.N” commit that bumps the version is taken, and it matches what `CHANGELOG.md` says for each. Dates are those of `CHANGELOG.md`.
- **Phase.** That of the commit subject's prefix; if it has none (or the ROADMAP counts the screenshot in another phase), the phase that cites it in `ROADMAP.md`, `UI.md` or `CHANGELOG.md`. The title is that of the ROADMAP heading.
- **Re-recorded.** Many screenshots are made again after landing. Here the first entry counts; if the last re-recording falls in another version, the line says so (“re-recorded in vX”) and what you see is the latest. The version read at the bottom right of the status bar in each screen capture (`v0.1.x`) is that of the build it was made with, and helps date it.
- **Pairs.** Light and dark theme, or Spanish and English, go together on one line. Each screenshot is an HTML image 480 px wide (440 px each in pairs; very wide strips and very tall columns are adjusted so they can be read). In front of each goes the commit that added it.

**How it is kept.** It is part of each phase's work (rule 2 of `CLAUDE.md`):

1. The PR of a phase that brings new screenshots adds its entry under “Unreleased”, in “By version”: the image with its description, grouped under the phase id and name as in the ROADMAP, and its line in “By feature”. If it is no longer in the “No screenshot” list, it is removed from there.
2. The version PR moves that block under the new version, with its date, and leaves “Unreleased” empty. The release notes (`docs/release-notes/`) carry the same screenshots with absolute URLs; the procedure is in `ROADMAP.md`, phase P1.
3. A re-recorded screenshot does not change place: “re-recorded in vX” is noted on its line.
4. This page does not touch the `README.md`. “By feature” is the list to choose from what to take there; the screenshot marked in each area is only a proposal.

---

## By version

From newest to oldest: Unreleased and 52 versions, 42 of them with new screenshots. Within each version, by phase, in the order they landed.

### Unreleased

Nothing yet.

### v0.2.16 · 2026-12-25

#### G20 · The denoiser on the graphics card

<a id="c-g20-card-denoise"></a><img src="ui/g20-card-denoise.png" width="480" alt="Three rows of three pictures. In each row the first is grainy, the second and the third are clean and look the same: glass objects on a grey floor; a red box, a brass cylinder and a blue ball on a bed of white pebbles; the same objects in thick smoke.">

Eight samples a pixel as they come, denoised by the graphics card, and by the CPU engine (`tools/gpu-denoise-check.mjs --sheet`): glasses, scattered pebbles and smoke.

#### G19 · Rounded edges on scattered copies and moving parts, on the graphics card

<a id="c-g19-copies-and-movers"></a><img src="ui/g19-copies-and-movers.png" width="480" alt="Four rows of three pictures: the graphics card's, the CPU's and their difference times ten. A heap of small red and brass boxes with rounded edges by a ball covered in white leaves; worn blocks and yellow steps scattered on a dark tray; a red box, a brass cylinder and a white tile with rounded edges, blurred as they turn; a worn box, wood, a labelled can and a cloth block, blurred too. The first two of each row are the same; the third is an even grain.">

Scattered copies and moving parts with rounded edges, wear, wood, cloth and a label: the card, the CPU and their difference × 10 (1024 samples, `tools/gpu-check.mjs --sheet`).

#### G18 · The graphics card is not given up, and it is said who renders

<a id="c-g18-who-rendered"></a><img src="ui/g18-who-rendered.png" width="480" alt="The application window in light theme with a result open: the example bottle cut by a plane, on a grey set. Under the file's name, the data of the image end in CPU, and a line below says: The CPU rendered it. Not on the GPU yet: caustics together with the section view, particles or drops.">

A result made by the CPU with a graphics card in the computer, and why: the example with the section view and *Caustics ▸ On* (1920 × 1080, 32 samples).

#### G16 · Portals on the graphics card

<a id="c-g16-gpu-portals"></a><img src="ui/g16-gpu-portals.png" width="480" alt="Three pictures of the same dim room side by side: a wide window on the left, a small one on the right wall, a small brass ball, a dark table and a blue sofa. The first two are the same, with the same light grain; the third, their difference times ten, is an even coloured grain with no shape of light in it.">
`g16-gpu-portals.png` · a room lit by the sky through two windows, 64 samples (`node tools/gpu-check.mjs --only portalRoom --samples 64 --sheet`): the graphics card, the CPU engine and their difference × 10 (twice their size). The noise of each against itself: 1.13 % and 0.99 %.

### v0.2.15 · 2026-12-24

#### G17 · Full on the graphics card

<a id="c-g17-gpu-full"></a><img src="ui/g17-gpu-full.png" width="480" alt="The application window in light theme with the example bottle in Full: a blue metallic body, a gold cap and a blank label on a grey set. The meter at the lower left reads Full, 256 samples, 5 seconds, GPU, denoised.">

The desktop program with the native engine and *Render with ▸ GPU*: the example in *Full*, drawn by the graphics card (256 samples in five seconds, with other programs using the card).

### v0.2.14 · 2026-12-18

#### K5 · Path guiding

<a id="c-k5-guiding"></a><img src="ui/k5-guiding.png" width="480" alt="Four renders of the same dim room side by side: a white window high on the left wall, a small brass ball on the floor and a dark blue sofa in the lower right corner. The first is smooth; the other three are equally grainy, the fourth a little grainier than the second and third.">
`k5-guiding.png` · `df3e99ff` · K4's window room lit by the sky through its portal (`rt --k5-numbers`, 160 × 120, shown twice as large): the reference of 4096 samples, K4's render of 64 samples (33.92 dB), the guided render of 64 samples with the learned shares (33.82 dB) and with the paper's half-and-half mixture (32.68 dB). The guide does not pay in this room (ROADMAP K5).

<a id="c-k5-guiding-switch"></a><img src="ui/k5-guiding-switch.png" width="480" alt="The Render window's Advanced section in the dark theme: Glass and mirror bounces, Diffuse bounces, Indirect clamp, Seed and Caustic quality above a new row, Path guiding, with three buttons Automatic, On and Off, Automatic pressed, and the note that the render first learns where the light comes from, then sends its rays there, and that the live viewport is not guided; Denoise, Strength and Guide through glass below.">
`k5-guiding-switch.png` · `df3e99ff` · Render ▸ Advanced ▸ **Path guiding** in an Interior scene, *Automatic* pressed, with its note that it renders without guiding for now and *On* turns guiding on (`node tools/k5-check.mjs`; re-recorded after the lead's call).

#### K4 · Engine for interiors, minimum set

<a id="c-k4-interior-recipes"></a><img src="ui/k4-interior-recipes.png" width="480" alt="A contact sheet of seven renders of the same living room, three in a row: a dark velvet sofa against the back wall, a grey window above it to the right, a brass floor lamp with a glowing white globe at the right and a wooden floor. Under each, its recipe's name and exposure (Morning window +2.85 EV, Midday window +2.92 EV, Afternoon window +2.98 EV, Overcast +2.28 EV, Night lamps +2.53 EV, Blue hour +2.43 EV, White studio room +2.19 EV) and its mean, blown-out and blocked pixels. The seven look nearly alike; Night lamps has a bright reflection on the floor.">
`k4-interior-recipes.png` · `8c8dbfd9` · the seven interior recipes on K2's example room in the Interior scene type, its window a portal (`node tools/k4-sheet.mjs`, the engine, 480 × 300, 128 samples, denoised, AgX, each at the exposure the automatic meter gives it): means 124.6 to 127.4 (8-bit luma), 1.29 to 1.32 % blown out (the lamp's globe), 0.03 to 0.07 % blocked. The recipes look alike in this room because its floor lamp gives most of the light (ROADMAP K4, the last ◆).
#### G15 · Caustics and glass converge faster on the card

<a id="c-g15-equal-time"></a><img src="ui/g15-equal-time.png" width="480" alt="A sheet of five rows of three renders each, every one after 30 seconds of rendering, with a caption under each giving the samples and the noise. Rows: a glass ball on a white floor with the bright focus of light behind it; the same ball beside a white wall that catches its focus; a glass box of water and a ball of milk-coloured glass; a glass box of milk and an orange ball; a camera lens seen front-on, a ring of black tube around dark glass with bright bars. Columns: the CPU engine, the graphics card before this change, the graphics card after it. In the before column the floor around the ball's focus, the wall and the milky ball are visibly grainier than in the other two; the after column is as clean as the CPU's or cleaner, with more samples than the CPU.">
`g15-equal-time.png` · `4efd57e0` · the graphics card against the engine at **equal time** (`node tools/g15-equal-time.mjs --sheet docs/ui/g15-equal-time.png --before before --after after --at 30`, 240 × 180 each): 30 s of rendering of `causticBall`, `causticWall`, `causticLiquid`, `causticMilk` and the generated lens, on `rt` with 20 threads (left), on the card before G15 (middle) and after (right), with the samples each made and its noise (two renders with other seeds). Before, the card made more samples and was still grainier (`causticBall` 0.73 % against `rt`'s 0.63 %, `causticWall` 2.83 % against 0.68 %); after it is the cleaner (0.33 % and 0.46 %).

<a id="c-g15-gpu-spot-point"></a><img src="ui/g15-gpu-spot-point.png" width="480" alt="Two rows of three pictures: GPU, CPU (rt) and their difference times ten. Top row, a glass ball on a grey floor lit by a narrow spot from the upper left, with a small bright focus of light on the floor behind it. Bottom row, the same ball in a darker room lit by a bare point light, with a large dark shadow and a bright focus inside it. The two renders of each row are the same picture; the difference is a fine grain, a little stronger around the ball.">
`g15-gpu-spot-point.png` · `4efd57e0` · point lights and spots now send caustic photons, in both engines (`tools/gpu-check.mjs --only causticSpot,causticPoint --samples 4096 --sheet`): a spot whose cone is about as wide as the ball (its photons take the cone where they meet the glass) and a point light with no size, whose focus no path could find before; means within 0.01 % and blocks within 0.29 % and 0.15 % RMS.

### v0.2.13 · 2026-12-15

#### E15 · Denoise guides through glass

<a id="c-e15-glass-guides"></a><img src="ui/e15-glass-guides.png" width="480" alt="Four renders in two rows of two of the same scene: a pane of glass over a label of vertical stripes (cream, red, black, blue, yellow, green) that runs on beyond the pane at both sides. Top left, the picture at 4 samples, grainy. Top right, denoised with the guides of the first hit: the stripes behind the glass are blotchy and the black one is smeared grey. Bottom left, denoised with the guides through glass: the stripes behind the glass are clean and their edges crisp. Bottom right, the render at 1024 samples, which the bottom left matches.">
`e15-glass-guides.png` · `eb0ca01e` · what the denoiser makes of a label seen through glass (`node tools/e15-sheet.mjs`, the engine, 320 x 180 per panel): a pane of glass 10 mm thick over a label of coloured stripes, at 4 samples (top left), denoised with the guides of the first hit (top right), denoised with the guides through glass (bottom left) and a 1024-sample render (bottom right). On the pane of the unit test (two-tone stripes) the error against the long render falls from 0.00111 to 0.00016.
#### E7c · The paint layers in the scene tree

<a id="c-paint-layers-tree"></a><img src="ui/paint-layers-tree.png" width="262" alt="The top of the Parts tree. Under the part called Body, indented, two rows: Rust, with a brush icon and the words Paint effect and an open eye, and Dust, dimmed, with a brush icon, the words Paint effect and a crossed-out eye. The other parts, Base and Label, have no rows under them.">
`paint-layers-tree.png` · `882fb000` · the paint layers under their part (`node tools/paint-layers-tree-shot.mjs`): the Body with a Rust layer and a Dust layer, the Dust hidden with its eye.

The path depth and clamp that count glass apart (E14).

#### E14 · Glass-aware path depth and clamp

<a id="c-e14-glass-depth"></a><img src="ui/e14-glass-depth.png" width="480" alt="A sheet of four renders of the same lens stack seen down its axis, a black tube with six clear glass elements in it and a bright panel behind. First, with one counter of 8 bounces and the old clamp: the inside is black except for the reflection of a softbox in the front element. Second, with the counter raised to 64 and the old clamp: the inside is a flat mid grey, the panel capped by the clamp. Third, with the glass counted apart (48 glass bounces beside 8 diffuse ones) and the same clamp: the inside is as bright as the fourth, the reference, and the highlights on the rim of the elements are clean. Fourth, the reference with a counter of 512 and no clamp, with a few speckles on the rim.">
`e14-glass-depth.png` · `5c7576ef` · the lens stack of the GPU check before and after (`node tools/e14-sheet.mjs`, the engine at 512 samples, 400 × 400, denoised): six clear 1.5 elements in a black tube, an iris and a bright panel behind them, a softbox in front. A ray to the panel crosses twelve glass surfaces. With one counter at 8 and a clamp of 1.2 (before) the inside is black; with the counter at 64 it is lit but the clamp caps it to a flat grey; with the glass counted apart (48 beside 8) and the same clamp it is the reference's picture (counter 512, no clamp), and the rim's highlights are not clipped.

<a id="c-gpu-lens-stack"></a><img src="ui/gpu-lens-stack.png" width="480" alt="Two rows of three pictures: GPU, CPU (rt) and their difference times ten. Both rows show the lens stack as a bright disc inside a dark ring, the top one unclamped and the bottom one with a clamp. The difference pictures are black with a noisy grain inside the disc and two brighter patches where the softbox is reflected.">
`gpu-lens-stack.png` · `5c7576ef` · the graphics card against the engine on the lens stack with the glass depth (`tools/gpu-check.mjs --only lensStack,lensStackClamp --samples 4096 --controls --sheet`): means within 0.23 % and blocks within 1.7 % RMS (99th percentile 6.5 %); with `GLASS_LOBE` off the means fall 17 %, with `GLASS_BUDGET` off 17 %, and with `GLASS_CLAMP` off on the clamped scene 28 %.

#### E7c · The brush, painting live

<a id="c-brush-live-paint"></a><img src="ui/brush-live-paint.png" width="480" alt="The Repackshot window with the example bottle in the viewport. A rust-coloured, soft-edged stroke covers the shoulders of the dark blue bottle body above the white label; the rest of the bottle is untouched. To the right, the brush's panel with the Rust layer, opacity 1, and the brush's radius, softness and strength.">
`brush-live-paint.png` · `c5b2a220` · a stroke of *Rust* over the body's shoulders in *Fast*, as it shows while it is made (`node tools/brush-bench.mjs --throttle 1 --strokes 4 --effect rust --shot docs/ui/brush-live-paint.png`): the layer is drawn over the part, lit as the part is, and only that stroke is on the bottle.


<a id="c-brush-surface-cursor"></a><img src="ui/brush-surface-cursor.png" width="480" alt="The Repackshot window with the example bottle in the viewport and a rust-coloured stroke over the shoulders of its dark blue body. On the right shoulder, where the surface turns away from the camera, the brush's cursor is a narrow ellipse lying on the bottle, a white ring with a dark halo and a smaller ring inside it. In the brush panel on the right, under Symmetry, Brush orientation shows two choices and Follow the surface is selected.">
`brush-surface-cursor.png` · `6e372ce6` · the brush following the surface (`node tools/brush-bench.mjs --throttle 1 --strokes 3 --effect rust --hover 696,412 --shot docs/ui/brush-surface-cursor.png`): the cursor lies on the part under the pointer and is an ellipse where the shoulder turns away; *Brush orientation* in the panel.
#### O7 · Lens generator from prescriptions

<a id="c-o7-lens-generator"></a><img src="ui/o7-lens-generator.png" width="480" alt="A grid of four renders, two across and two down, of a camera lens on a dark grey studio floor and wall. Top left, front-on, uncoated: a grey tube ring around dark round glass in faint concentric rings, with two tall white vertical bars side by side across the middle (a strip light reflected in two glass surfaces, the left one taller), a pale many-sided patch between them (the iris), and two small bright round dots, one at each side. Top right, at three quarters, uncoated: a black tube lying from the upper left to the lower right with its open end showing grey ellipses of glass inside and a few specks. Bottom left, front-on, coated: the same view, but the glass is very dark blue-black with the two bars tinted lilac and pale blue, the same two white dots, and the many-sided patch dark grey-green. Bottom right, at three quarters, coated: the tube's open end shows dark plum glass with a pale yellow-green curved highlight and a thin curved line.">
`o7-lens-generator.png` · `6414266f` · A double Gauss made by *Add ▸ Lens (from a prescription)…* at 50 mm, lit as a product shot is: a small strip softbox at the left, a small round kicker near the camera's axis, a thin overhead strip, and a dim room (`tools/o7-sheet.mjs`, the engine at 768 samples with E14's glass depth, the denoiser, 640 × 480 each). Front-on and at three-quarters, uncoated (the lens glass) and coated (the multicoat). Six elements of true spherical glass (two cemented doublets), the edges inked, a nine-blade iris, two baffles and the tube. The strip shows as bars in the front glass with the arcs of the surfaces behind it, and the iris's polygon shows through the whole stack. The coated glass is deep blue-violet and dark, with lilac and pale-blue highlights: head on, the film on this high-index glass reflects about 0.3 to 0.8 % in red and green and 2.0 to 2.4 % in blue, against 6 to 7 % bare, so the room it reflects comes back blue. The cemented faces carry no film (the first version of this sheet had an amber crescent over a third of the glass: the engine put the air-designed film on the glass-to-glass interfaces, 4 to 13 % reflectance instead of 0.007 %). For the verdict on the coated look.

### v0.2.12 · 2026-12-15

Real fuzz on woven fabrics (M5b); thin-film coatings and optics/electronics materials (M7); Direct and Orbit light placement (L10); the shape of a light: profiles, gobos, flags and reflectors (L11); pins on the environment (W1); the brush's panel (a fix); and the viewport toolbar on the left (a setting).

#### M5b · Fuzz

<a id="c-m5b-fuzz"></a><img src="ui/m5b-fuzz.png" width="480" alt="A sheet of eight renders of balls of fabric on a grey floor, in two rows of four. The top row shows fuzzy fabrics: a deep red velvet ball covered in upright fibres, a tan felt ball with a fine short fuzz, a grey flannel ball with fibres lying over it and a yellow-green tennis-ball felt ball with a coarse pile whose fibres stand out against the floor at the rim. The bottom row shows the same four fabrics with their fuzz off, smooth balls with only a soft glow: the red one a plain satiny ball, the tan one speckled, the grey one with pale speckles and the yellow-green one plain.">
`m5b-fuzz.png` · `d46c450c` · the fuzzy fabrics of the catalogue (`node tools/m5b-sheet.mjs`, the engine at 96 samples, 480 x 360, denoised, camera 120 mm away): a ball of 36 mm of *Velvet* (0.5 mm pile), *Felt* (0.4), *Flannel* (0.65) and *Tennis-ball felt* (1.4), above with their fuzz (real fibres, S8's strands grown from the fabric's own density, length, lean and colour; 60,000 of them on each ball, the cap) and below the same fabric with *Fuzz* at 0, the sheen alone. The numbers of the four fabrics are ◆ a first look (Fable's call).

<a id="c-gpu-fuzz"></a><img src="ui/gpu-fuzz.png" width="480" alt="Three rows of three pictures: GPU, CPU (rt) and their difference times ten. The top row shows a pink velvet box, a grey flannel one and a yellow-green tennis-ball ball, all furry. The middle row shows two dark balls, one red and one olive green, lit from behind, with a bright furry rim. The bottom row shows a small pink ball far away on a grey floor. In each row the GPU and the CPU pictures look the same and the difference is speckle.">
`gpu-fuzz.png` · `d46c450c` · the graphics card against the engine on the fuzz (`tools/gpu-check.mjs --only fuzzFabrics,fuzzGrazing,fuzzBlend --sheet`): three fuzzy fabrics from close, two balls lit from behind at a grazing angle, and a velvet ball far enough that half of its fibres are grown; at 4,096 samples the means are within 0.1 % and the blocks within 0.38 % (RMS) in the first, 0.06 % in the last and 1.58 % in the backlit one (the noise of fibres lit through).
#### M7 · Thin-film coatings and optics/electronics materials

<a id="c-m7-films"></a><img src="ui/m7-films.png" width="480" alt="A sheet of renders of coatings and optics materials. The top row shows five 80 mm balls of glass over a dark floor: a violet lens element whose reflections of the lights are white, and four coated glasses whose reflections are tinted by the film, a green and magenta multicoat, an amber one, a blue one, and an IR-cut glass with a cyan reflection and a blue-green body, each with a rainbow sheen at the rim. The middle row shows a violet silicon sensor slab with its film, with a sheen turning to magenta at the right edge, the same slab without it in a flatter lilac, a satin gold ball, a black flocked ball and a black ceramic ball. The bottom row shows a lens stack in a black flocked tube seen from slightly off its axis: with uncoated elements it reflects white and a violet tint, with multicoated ones the reflections are green, yellow and magenta.">
`m7-films.png` · `8995a892` · the coatings and the new presets of the catalogue (`node tools/film-sheet.mjs`, the engine at 1024 samples, 256 px cells, 0.3 of a stop down, a soft box and a strip over a dark floor): five 80 mm balls (a bare lens element, the three coated glasses and the IR-cut glass), the sensor with and without its film, the satin gold, black flock and black ceramic, and a lens stack of three elements in a flocked tube, uncoated and multicoated. `--no-film` is the control: the same sheet with every film off has the white reflections of plain glass.

<a id="c-gpu-film"></a><img src="ui/gpu-film.png" width="480" alt="Three pictures side by side: GPU, CPU (rt) and their difference times ten. Four glass balls, one bare and three with a multicoat designed at 620, 410 and 700 nanometres, a half disc of IR-cut glass and a violet sensor slab on a dark floor. The two renders show the same tinted reflections; the difference is noise.">
`gpu-film.png` · `8995a892` · the graphics card against the engine on the coated glass and the sensor (`tools/gpu-check.mjs --only thinFilm --samples 4096 --sheet --controls`): means within 0.16 % and blocks within 0.97 % RMS (99th percentile 5.3 %); with the film switched off in the shader the same scene differs by 3 % in the mean and 24 % in the blocks, as it must.

#### L10 · Direct and Orbit light placement

<a id="c-l10-direct"></a><img src="ui/l10-direct.png" width="480" alt="The Repackshot window with the example bottle in the middle of the viewport, and, on the right, the inspector of a light called Area with three buttons side by side at its foot: Place by reflection, Direct and Orbit.">
`l10-direct.png` · `71719f77` · **Direct**, from the real interface (`node tools/l10-placement-sheet.mjs`, the Fast preview): a new rectangle light after a click on the bottle's body; it stands over that point along the smoothed normal of the surface and aims at it. The inspector's foot shows the three placement buttons.

<a id="c-l10-orbit"></a><img src="ui/l10-orbit.png" width="480" alt="The same window while a drag is under way: a light grey hint over the top of the viewport reads Drag to carry Area around the product, click a part to orbit that point, click on nothing for the centre, Esc ends.">
`l10-orbit.png` · `71719f77` · **Orbit**: the hint over the viewport while a drag carries the light around the product; its azimuth changes and its distance and aim stay.

#### L11 · Emitters with a profile, gobos, flags and reflectors

<a id="c-l11-light-shaping"></a><img src="ui/l11-light-shaping.png" width="480" alt="A sheet of six renders of the same still life, a gold cylinder on a red box with a white ball and a blue ball in front. Top left: a bare spot light on a pale wall behind the parts, a bright disc with a clear soft edge and the parts' shadows on the wall. Top right: the same spot with a window as its gobo, the wall lit only through the panes, a lattice of light with dark bars and the shadow of the cylinder across it. Middle left: the same spot with a hot centre, the disc brightest in the middle and fading to nothing at its rim instead of ending in an edge. Middle right: a rectangular panel with a feather, a hot centre, barn doors and a grid over a grey floor, a soft beam with no edges. Bottom left: a rim light from behind, the floor and the box bright. Bottom right: the same rim light with a flag near the panel, hidden to the camera: the left half of the floor, the egg, the box and the cylinder lose their rim light in a large soft shadow with a hard edge far behind, and the flag itself is not in the picture.">
`l11-light-shaping.png` · `f6908348` · the GPU check's L11 scenes as the engine renders them at 512 samples, denoised, 640 × 480 shown at half size (`node tools/l11-sheet.mjs`; the scenes are those `tools/gpu-check.mjs --only wallPlain,wallGobo,wallHot,profilePanel,flagNone,flagRim` writes): a spot on a wall behind the parts, bare, with a window as its gobo and with a hot centre; a panel with a feather, a hot centre, barn doors and a grid; a rim light from behind without and with a flag (a part hidden to the camera) that cuts its left half. For the verdict on the look of the hot centre's fall-off, the soft gobo and the flag's shadow.

<a id="c-gpu-light-shapes"></a><img src="ui/gpu-light-shapes.png" width="480" alt="Three rows of three pictures: GPU, CPU (rt) and their difference times ten. First row, a spot with a gobo of round holes turned by 20 degrees, projecting bright discs on the floor and on the box and the balls. Second row, a panel with a feather, a hot centre, barn doors and a grid, a soft beam on a grey floor. Third row, a rim light from behind with a flag, with its hard shadow on the floor at the right. The two renders of each row are the same picture; the difference is noise.">
`gpu-light-shapes.png` · `f6908348` · the graphics card against the engine on the L11 scenes (`tools/gpu-check.mjs --only goboSpot,profilePanel,flagRim --samples 4096 --sheet`): means within 0.07 % and blocks within 0.99 % RMS (99th percentile 4.7 %); with `SHAPES` off in the shader the gobo scene differs by 149 % in the mean and 300 % in the blocks, as it must.

#### The toolbar on the left (a setting, no phase)

<a id="c-toolbar-left"></a><img src="ui/toolbar-left.png" width="440" alt="The Repackshot window at 1280 by 800 with the example bottle in the middle of the viewport. Down the left edge of the viewport, a column of white icon buttons: the tools, a thin line, frame all, views, guides and projection, the words Zones and Meter, a thin line and the lock. The camera chip is at the top right and the meter card stands to the right of the column, in the bottom left corner."> <a id="c-toolbar-left-touch"></a><img src="ui/toolbar-left-touch.png" width="440" alt="The same on a touch screen at 1000 by 668 with a pixel ratio of 2: the column's buttons are bigger, the column ends in a soft fade at the bottom where it still scrolls, and the meter card stands to its right."><br>
`toolbar-left.png` and `toolbar-left-touch.png` · `0313073f` · *Settings ▸ Preferences ▸ Viewport and navigation ▸ Toolbar position ▸ Left*: the viewport's tools as a column down its left edge (left: 1280 × 800, the column fits; right: 1000 × 668 on a touch screen, where it scrolls and fades at the bottom). Taken with `node tools/toolbar-left-check.mjs` (headless Chromium, software rendering); the responsive test checks both positions.
#### W1 · Environment pins

<a id="c-w1-pins-sheet"></a><img src="ui/w1-pins-sheet.png" width="480" alt="A sheet of engine renders of pins painted on the environment. At the top left, a bottle-shop scene of polished chrome parts in a dim studio, a box, a cylinder and balls, each showing a small bright round reflection of a pin and a soft one. Beside it, glossy parts (a blue cylinder, a gold box, a chrome ball and a white ball) under a large soft strip, with long soft highlights. Below, four chrome balls on a dark ground, each with one pin reflected in it: a small hard white dot, a larger soft oval, a hard-edged light rectangle and a thin curved strip. On the right, one large chrome ball with three highlights, two white and one warm, and a small cross over the centre of each.">
`w1-pins-sheet.png` · `c6de9e19` · the pins of the environment, rendered by the engine (`node tools/w1-sheet.mjs`, 1024 samples, 300 px cells): a 6° hot disc and a soft one on chrome; a 110° × 16° strip and a disc on glossy parts; each shape alone on a chrome ball (a 3° hard disc, a 20° soft disc, a 40° × 25° hard rectangle, a 100° × 6° strip); and **Place highlight** on a mirror ball: three clicks (the crosses) and a pin of its own colour put where the environment is reflected there, with the environment turned 30°; each highlight lands on its cross.

<a id="c-w1-pins"></a><img src="ui/w1-pins.png" width="480" alt="The Repackshot window with the example bottle in the viewport and, on the right, the Environment section of the inspector scrolled to Pins: three buttons Disc, Rectangle and Strip, an unrolled grey picture of the environment with two numbered markers and outlines (a small circle and a long thin strip), and the controls of Pin 1, a disc, and Pin 2, a strip: Azimuth, Elevation, Intensity, Colour temperature, Radius or Width and Height, Soft edge, and Place highlight with a trash can. A toast at the foot of the viewport reads Pin 2 now reflects at that point.">
`w1-pins.png` · `c6de9e19` · the pin editor in the real interface (`node tools/w1-check.mjs`, the Fast preview): two pins added, the first dragged on the unrolled preview, the second placed with *Place highlight* by a click on the bottle's body.

<a id="c-gpu-pins"></a><img src="ui/gpu-pins.png" width="480" alt="Two rows of three pictures: GPU, CPU (rt) and their difference times ten. The top row is polished chrome parts under a hot pin and a soft one, the bottom row glossy parts under a large soft strip on a pale floor. In each row the two renders look the same; the difference is noise, concentrated on the highlights in the top row.">
`gpu-pins.png` · `c6de9e19` · the graphics card against the engine on two pin scenes (`tools/gpu-check.mjs --only pinHot,pinStrip --samples 4096 --controls --sheet`): means within 0.03 % and blocks within 1.85 % RMS (99th percentile 9.2 %) for the hot pin on chrome, 0.26 % (0.83 %) for the strip on glossy parts; with the pins switched off in the shader the same scene differs by 49 % in the mean.
#### The brush's panel (E7c, a fix)

<a id="c-brush-panel-before-1000"></a><img src="ui/brush-panel-before-1000.png" width="440" alt="The interface at 1000 by 668 with the brush on, before the fix: a wide card with three rows of controls (layer, effect and material buttons, opacity, paint and erase, radius, softness, strength, symmetry, pressure, undo, redo, Done) and a line of hints lies over the middle of the viewport, hiding the top of the bottle being painted."> <a id="c-brush-panel-after-1000"></a><img src="ui/brush-panel-after-1000.png" width="440" alt="The same window after the fix: the whole bottle is in view, with a one-line chip under the toolbar reading Painting on Cap, one finger paints, two move the view; the brush's controls are a panel on the right, with Brush, Cap, Done and a fold arrow on top and, below, the steps What to paint and The brush, numbered 1 and 2, with the controls one under another."><br>
`brush-panel-before-1000.png` and `brush-panel-after-1000.png` · `3e98742d` and `6dff1be9` · the brush on over the cap of the example at 1000 × 668 CSS pixels (pixel ratio 2, a touch screen), before (left) and after (right) the fix: before, its toolbar covered 28 % of the canvas, with the part under it; after, the controls are a panel beside the picture, in numbered steps, and cover none of it (`node tools/brush-panel-check.mjs`, headless Chromium with software rendering; the numbers of the test at the other sizes are in `tests/responsive-layout-browser.test.ts`).

### v0.2.11 · 2026-12-14

Strands: hair, fur, grass and fuzz (S8); a fix for the Android app.

#### S8 · Strands

<a id="c-s8-strands"></a><img src="ui/s8-strands.png" width="480" alt="Five renders of a small patch of ground with fibres growing on it, in two rows of three and two. Top left: short light-brown fur lying over, a dense pile that catches the light. Top centre: tall, thin, bright green grass blades in clumps, standing and bending. Top right: a flat haze of very short pale grey fibres. Bottom left: stiff, even, upright grey-brown brush bristles. Bottom centre: long, curling, orange-brown hair falling over the patch.">
`s8-strands.png` · `3c0cacec` · the five presets of the *Strands* section grown over a 100 x 80 mm patch of ground beside the example product and rendered by the engine (`node tools/s8-sheet.mjs`, 480 x 360 at 96 samples, denoised): *Short fur*, *Grass*, *Fuzz*, *Brush bristles* and *Long hair*. Each strand is a chain of cubic Bézier segments shaded by a fibre's lobes; the patch is 32,000 (fur), 12,000 (grass), 96,000 (fuzz), 20,000 (bristles) and 9,600 (hair) strands. The densities, lengths, thicknesses and colours are ◆ a first look (Fable's call), not a photographic decision: the fur and the hair are paler than a real coat, which the colour and the sheen set.

Thin-film coatings and the materials of optics and electronics (M7).

### v0.2.10 · 2026-12-14

No new screenshots: two fixes for the Android app.

### v0.2.9 · 2026-12-14

The woven material (M5a); the liquid's options (S10, no screenshot); the responsive layout (a fix, no phase).

#### M5a · The woven material

<a id="c-m5a-woven"></a><img src="ui/m5a-woven.png" width="480" alt="A sheet of renders of woven fabrics. The top row shows four close-ups of the same red and cream yarn in plain, twill 2/1, twill 3/1 and five-harness satin: a checkerboard of short red and cream bars, a diagonal, a steeper diagonal and long red floats with scattered cream dots. Below, eight pairs of rows: a ball of each catalogue fabric (poplin, twill, denim, satin, panama, herringbone tweed, jersey, gabardine) seen from a metre, soft and a little glowing at its rim, and a twelve-millimetre close-up of its surface where every thread shows: the panama's basket of paired threads, the tweed's zig-zag, the jersey's rows of V-shaped stitches, the denim's blue diagonal over white."><br>
`m5a-woven.png` · `6b9ad89c` · the woven fabrics of the catalogue (`node tools/woven-sheet.mjs`, the engine at 1024 samples, 256 px balls of 100 mm, half a stop down): one yarn in four weaves at a centimetre, then each fabric from a metre and from a centimetre.

<a id="c-gpu-woven"></a><img src="ui/gpu-woven.png" width="480" alt="Two rows of three pictures: GPU, CPU (rt) and their difference times ten. Seven woven fabrics of the catalogue on a box, a cylinder, a ball and a torus seen from a distance, and the same seen from close under a small lamp, where every thread is three pixels. The first two columns look the same; the third is noise."><br>
`gpu-woven.png` · `6b9ad89c` · the graphics card against the engine on the woven fabrics (`tools/gpu-check.mjs --only woven,wovenClose --samples 4096 --sheet`): means within 0.02 % and blocks within 0.28 % RMS.

#### The responsive layout (a fix, no phase)

<a id="c-responsive-before-1180"></a><img src="ui/responsive-before-1180.png" width="440" alt="The interface at 1180 by 790 before the fix: the viewport's toolbar runs under the camera chip, which covers the end of it, with the lock button cut in half behind the chip."> <a id="c-responsive-after-1180"></a><img src="ui/responsive-after-1180.png" width="440" alt="The same window after the fix: the toolbar ends in a soft fade where it scrolls, the camera chip shows the camera's name and sits beside it, and nothing overlaps."><br>
`responsive-before-1180.png` and `responsive-after-1180.png` · `7e5bf6ce` and `ff706417` · the interface at 1180 × 790 CSS pixels, both panels open, before (left) and after (right) the fix: the width of an Android tablet whose pixel ratio is about 1.7, where the report came from. Taken from the dev server in headless Chromium with software rendering; the test (`tests/responsive-layout-browser.test.ts`) leaves a picture per size and language in the folder named by `REPACKSHOT_RESPONSIVE_SHOTS`.

<a id="c-responsive-before-1000"></a><img src="ui/responsive-before-1000.png" width="440" alt="The interface at 1000 by 668 before the fix with the scene panel open as a drawer over the viewport."> <a id="c-responsive-after-1000"></a><img src="ui/responsive-after-1000.png" width="440" alt="The same window after the fix: the scene drawer is open, the toolbar scrolls beside the camera chip and the bottom cards have room."><br>
`responsive-before-1000.png` and `responsive-after-1000.png` · `7e5bf6ce` and `ff706417` · 1000 × 668, where the panels are drawers: the scene drawer open over the viewport, before (left) and after (right). At this width the overlap of the first picture did not yet show (the viewport is wide while the panels are folded); the fix is what keeps the toolbar and the chip apart in the portrait sizes and the cards apart in a low window.

### v0.2.8 · 2026-12-13

Scatter and instances (S1); volumes (S5); smoke and steam (S6); rendering across computers (Y13, no screenshot yet).

#### S6 · Smoke and steam

<a id="c-s6-smoke"></a><img src="ui/s6-smoke.png" width="480" alt="Three renders side by side of the example bottle (a dark blue glass bottle with a white label and a gold cap) on a dark grey floor, with a gas rising from the cap. Left: a soft, thin wisp of white steam that curls as it climbs and thins out. Centre: a slightly denser, greyer column of smoke that bends as it rises and breaks up at the top. Right: a wide, pale mist that spreads around the cap and up, much broader than the other two."><br>
`s6-smoke.png` · `1e373918` · the three gas presets baked by the engine's own solver (rt.wasm, 64 cubed; 48 for the mist) and rendered by the engine at an instant of each (`node tools/s6-sheet.mjs`, 640 x 480 at 192 samples, denoised): *Steam from a cup*, *Rising smoke* and *Soft mist plume* over the example bottle, the source on top of its cap and *Amount* at 2 for the small picture. The looks (the densities, the colours, the forward glow, the rise, swirl and fade each knob stands for) are a first look (◆: the lead's call, rule 11). Not the interface: the controls of the new effect are in *Scene ▸ Ambient*, and no capture of them was taken in this phase.

#### S5 · Volumes: haze, light shafts and ground fog

<a id="c-s5-volumes"></a><img src="ui/s5-volumes.png" width="480" alt="Four renders in a two by two grid. Top left: the studio's parts (a cream cylinder on a pink box, a white ball and a glossy blue ball) in a soft haze that glows round the key light and fades the distance to grey. Top right: the same parts in ground fog, their bases lost in it and their tops clear. Bottom left: a dark room with the sun coming through a window on the right and lighting a beam of dusty air across it, and a bright patch on the far wall. Bottom right: the same room with a blind across the window: three separate beams with dark air between them."><br>
`s5-volumes.png` · `91f34544` · haze, ground fog and light shafts, rendered by the engine (`node tools/s5-sheet.mjs`, 640 x 480 at 512 samples, denoised): the gpu check's scenes `hazeStudio`, `groundFog`, `shaftsWindow` and `shaftsBlind`. The shafts are not a primitive: the haze of the room is lit where the sun gets through the window and dark behind what blocks it. The densities, the anisotropy and the heights are a first look (◆: the lead's call, rule 11).

#### S1 · Scatter and instances

<a id="c-s1-scatter"></a><img src="ui/s1-scatter.png" width="480" alt="The application with a flat grey plane seen from a low angle, covered edge to edge by ten thousand small white pebbles of different sizes, piled a little over the plane's edge on the far side. On the left, the parts tree with a Sphere and a Plane, the Plane selected. On the right, the inspector's Primitive section (a 300 by 300 millimetre plane) and under it the open Scatter section: the part to scatter (Sphere), a preset list, Surface chosen, faces up, density 50, limit 10,000, minimum distance 0, sizes 0.6 to 1.4, stretch 0.35 and the other fields."><br>
`s1-scatter.png` · `3b43d733` · the Scatter section on a plane (*Scatter this part*: a 1.6 mm ball; the *Pebbles* preset with the density raised to 50 per cm² and the limit to 10,000), in *Fast* (`tools/s1-check.mjs --copies 10000 --gpu`: the browser's own graphics, ANGLE on the card; the earlier captures are SwiftShader's). The ten thousand copies are one instanced mesh, one draw call; the project saves the numbers and makes the same copies again on open. The defaults and the presets' numbers are a first look (◆: the lead's call, rule 11).

### v0.2.7 · 2026-12-13

The graphics card renders everything: caustics, Finish by Noise, the passes and the light groups (G13, G14); deliverables: presentation mode (Y3), USDZ and glTF (Y4), line drawing (Y6), material sheet (Y9), furniture deliverables (K6); camera walk, moves, handheld and motion blur (N3, N4, N5); light: the clear field (L1), fine control and linking (L8), false colour, meter and bake (L9), the library of environments (W2); metals with their edge (M4); the floor reflection and the render region (E5b-2); veiling glare and lens effects (O3, O6); the room and sample furniture (K2, K7); texture drag, UV editor and brush (Y8, Y10, E7c); the 3D mouse (Y11), live links (Y12); the tertiary greys (H1).

#### E7c · Brush mode

<a id="c-brush"></a><img src="ui/brush.png" width="480" alt="The example bottle in the viewport with its label selected and a toolbar over the top of the viewport: the layer Rust, Effect and Material buttons, opacity, fill, clear and delete; Paint and Erase, radius, softness, strength, symmetry and the two pressure switches, undo, redo and Done. A round brush outline sits on the label, which has a speckled grey-brown stroke across it."><br>
`brush.png` · `7233fa38` · `B` on the selected label (`tools/uv-brush-check.mjs`, Fast, 1500 × 900 shown at 480 px wide): the part's second set of UVs made by *Make UVs for painting*, a *Rust* layer, and one stroke dragged over the label (the history says *Paint on Label*; one undo takes it back).

#### Y10 · UV editor

<a id="c-uv-editor"></a><img src="ui/uv-editor.png" width="480" alt="A window titled UV editor with the label part: on the left the unit square with two islands, a thin one over a wide one, drawn in blue with the stretch heatmap; on the right the tools, Unwrap with its mode, Cut, Stitch, Relax, Pack, Unpin all, the Checker and Stretch switches with a colour ramp, Export SVG and Export PNG, and a line saying 2 islands, 128 triangles, stretch 0.01."><br>
`uv-editor.png` · `7233fa38` · the editor on the painting set of the example's label (`tools/uv-brush-check.mjs`): *Relax* took the planar chart's stretch from 0.27 to 0.01 and *Pack* fitted the two islands in the square; the Stretch switch paints the layout from blue (true) to red (pulled).


#### N5 · Motion blur

<a id="c-n5-motion-blur"></a><img src="ui/n5-motion-blur.png" width="480" alt="A sheet of four renders of the same still life, a gold cylinder on a red box with a white ball and a large blue ball in front, under a soft grey studio. Top left, shutter closed: everything is sharp. Top right, the box has turned 52 degrees while the shutter was open: its corners are smeared into arcs while the cylinder, the balls and the floor stay sharp. Bottom left, the blue ball slid 90 millimetres to the right: it is a pale blue streak with a bright highlight line running to the edge of the frame, the rest sharp. Bottom right, the camera moved 90 millimetres to the right: everything is smeared sideways, the cylinder, the box, the white ball and the blue ball, the nearest ones the most."><br>
`n5-motion-blur.png` · `15614bf1` · The GPU check's scenes (`motionSharp`, `motionSpin`, `motionSlide`, `motionCamera`) as the engine renders them at 512 samples, denoised, 640 × 480 shown at half size (`tools/n5-sheet.mjs`): the shutter closed, the box turning 52°, the large ball sliding 90 mm, the camera moving 90 mm. Every sample of a pixel draws its own time inside the exposure; the card gives the same pictures (means within 0.02 %, blocks 0.2 % RMS at 4096 samples). For the verdict on how the blur reads: the 180° default shutter angle is the lead's (◆).


#### K6 · Furniture deliverables

<a id="c-k6-dimensions"></a><img src="ui/k6-dimensions.png" width="480" alt="The example bottle seen at three quarters on a pure white ground, with three black dimension lines drawn over it: a vertical one to the left of the bottle labelled 121 mm with an arrowhead at each end, and two along the base edges labelled 63 mm each, with extension lines."><br>
`k6-dimensions.png` · `81bc91e5` · File ▸ Export ▸ Furniture deliverables…, *Silhouette with dimensions* (`tools/k6-check.mjs`, engine at the Fast quality, 1600 × 1200 shown at 480 px wide): the product rendered with its background hidden and put over white, with the dimension layer drawn from the model's own bounds (width, depth and height in millimetres) as an SVG that is also written apart and as a transparent PNG.

<a id="c-k6-variant-sheet"></a><img src="ui/k6-variant-sheet.png" width="480" alt="A white sheet with three square renders in a row of the example bottle in a studio, each in a different material (dark grey gloss, blue-grey metallic paint, white paper), with its name in bold under it: Gloss ABS, Metallic paint and Paper, each followed by All parts."><br>
`k6-variant-sheet.png` · `81bc91e5` · *Variant sheet* with three colourways (a material on all the parts), made by `tools/k6-check.mjs` with the engine: one square tile per variant, all lit and framed alike, labelled; it reuses the material sheet's layout and compositor.

#### O6 · Lens effects

<a id="c-o6-lens-effects"></a><img src="ui/o6-lens-effects.png" width="480" alt="A grid of twelve panels, four across and three down, of one scene: a dark product in front of a bright window on a dark floor, with a small very bright light at the window's upper right. Row one: the render as it is; with ghost flare only, soft-edged grey hexagons, a large faint one over the product and a smaller pair at the lower left with a faint coloured fringe, and a small one beside the light; with the diffraction star only, six thin spikes with coloured tips; with bloom only, a wide soft glow at the upper right. Row two: halation only, an orange glow around the light; dust only, faint grey specks on the window; scratches only, almost nothing visible; all effects together. Row three, with a sun for the light: the render; ghosts through a single-layer coated lens, soft lavender hexagons; ghosts through a multi-layer coated lens, a dim blue disc and a blue dot; and a four times crop of the window where the scratches fall, two faint diagonal lines.">
`o6-lens-effects.png` · `7d95b701` · A dark product in front of a bright window, with a small light far brighter than white (about 1200 times; a sun, about 100 000, in the third row), through a traced double Gauss, a six-blade iris at f/16 (`tools/o6-sheet.mjs`, the engine at 256 samples, 480 × 270 each, the effects made by the application on the linear image): the render, each effect alone and all together. The ghosts are the iris's hexagon as a defocused image: soft edges (the circle of confusion), each colour band traced with its own glass index so the rims are fringed, added to the scene so it shows through; the large faint one with the smaller bright one inside it at the lower left are two different ghosts overlapping, not a ring. A multi-layer coated lens gives ghosts about a thousand times fainter than the uncoated one: the third row has the single-layer and multi-layer lens with the ghost control at its maximum (4) and a sun for the light, and the multi-layer one is still a dim blue. The star, bloom and halation read as intended; the dust is subtle. The scratches panel uses the seed (of the first 80) whose scratches fall on the window, and the crop magnifies them: at 1:1 they are hairlines. For the verdict on the default strengths.
#### O3 · Veiling glare

<a id="c-o3-veiling-glare"></a><img src="ui/o3-veiling-glare.png" width="480" alt="Two renders of the same scene side by side. A tall, dark rectangular product stands on a dark floor in front of a bright rectangular window that fills the middle of the frame, on a black wall. On the left, without the veil: the product is near black, the wall around the window is black and the floor is dark grey. On the right, with the veil of an uncoated lens: a soft halo of light spreads from the window's edges over the wall, the product's face is lifted to a dark grey and the wall and floor are grey, so the blacks are raised and the contrast between window and product is lower.">
`o3-veiling-glare.png` · `170911a8` · A dark product in front of a bright window through a traced double Gauss with uncoated glass, before and after the veiling glare (`tools/o3-sheet.mjs`, the engine at 1024 samples, 640 × 360 each, the veil made by the application on the linear image, 7.7 % of the light with the lens's own knob at 1): the halo around the window, the product's face lifted about three times and the black wall raised. For the verdict on the strength and the kernel.

.
#### H1 · The tertiary greys, before and after

<a id="c-h1-contrast"></a><img src="ui/h1-contrast.png" width="480" alt="Four crops of the part inspector, Material section, side by side: light theme before and after, then dark theme before and after. In the after crops the slider handles, the unit marks and the empty-state marks, drawn in the tertiary grey, are slightly darker on the light panel and slightly lighter on the dark panel; the text is the same.">

`h1-contrast.png` · `8e330a98` · the inspector of a part (*Material*), the same panel in the light and dark themes, before and after the tertiary grey (`ink-3`) was raised to 3:1 on every surface (light `#9a9a9a` to `#7a7a7a`, dark `#6b6b6b` to `#787878`). The secondary text (`ink-2`) and the primary one did not change.
#### K7 · Sample furniture and the interiors scene of the CI

<a id="c-k7-assets"></a><img src="ui/sample-furniture.png" width="480" alt="The Sample furniture window over the application: eight cards (sofa, arm chair, wooden chair, coffee table, wooden table, shelf, ceiling lamp, potted plant), each with its author, source page, CC0-1.0 licence, size and a Download and add button.">

`sample-furniture.png` · `e7ff5cb2` · *Add ▸ Sample furniture ▸ Browse sample furniture…* (`tools/k7-check.mjs`): the eight Poly Haven models, each with its author, source page, licence, the day it was checked and its size; nothing is downloaded until a button is pressed.

<a id="c-k7-interiors"></a><img src="ui/interiors-ci.png" width="480" alt="A dim living room seen from a corner at eye height: a dark velvet sofa under a window on the back wall, a brass floor lamp with a glowing white globe on the right, a wooden floor.">

`interiors-ci.png` · `e7ff5cb2` · the interiors scene of the CI (`tools/interiors-sheet.mjs`): the procedural example room in the Interior scene type, 640 × 400, 64 samples, denoised, rendered by the native `rt`; the file, the number of rays and this picture are pinned.

#### W2 · The library of environments

<a id="c-environments"></a><img src="ui/environments.png" width="480" alt="The whole window, dark theme, with the Environment section open in the inspector at the right. Under the heading Environments is a search field and the group Studio with 20 thumbnails in three columns, each a grey ball and a chrome ball on a floor lit by that environment, with its name under it (Single softbox, Softbox pair at 45 degrees, Three-point, Edge strips and so on); Three-point has a white frame as the one applied. Below, the closed groups Outdoor 11, Indoor 8 and Panoramas 8. In the viewport the example bottle is lit by the three-point environment."><br>
`environments.png` · `6ddab119` · *Environment ▸ Environments* (`tools/w2-check.mjs`): the 39 recipes of our own and the eight preloaded panoramas by kind, with search, each recipe's thumbnail rendered by the engine on a chrome ball and a grey ball, and the recipe *Three-point* applied. Under the groups, *Save the environment as a file* (HDR or EXR, 512 to 4096 wide).

#### K2 · Room, portals and exterior view

<a id="c-room"></a><img src="ui/room.png" width="480" alt="The Fast viewport with a room seen from outside: a wooden floor, the back wall and the left wall in white with a square window in the back wall, the front wall and the ceiling not drawn because they face away from the camera. A round handle sits at the middle of the window and a square one at its upper right corner. The left panel lists the Room group with its floor, ceiling, four walls, skirting and window glass; the right panel is the Room section: kind, width, depth, height, skirting, the hide-wall button, a finish for each surface and the Window 1 block."><br>
`room.png` · `e3bc4dcd` · A room with a window in Fast (`tools/k2-check.mjs`): the room's surfaces in the Scene panel, the Room section in the inspector, and the handles on the window (round to move, square to resize). The walls between the camera and the room are not drawn from outside.

#### L9 · False colour by zones and the light meter

<a id="c-false-colour"></a><img src="ui/false-colour.png" width="480" alt="The example bottle in the Full view painted in flat colours: purple, blue, teal, green, yellow-green, amber and red. The backdrop is mostly green and amber, the bottle's body teal and green with an amber band, a small red patch of clipped highlight on its cap. At the right a legend lists the exposure zones from VIII+ (clipped, red) down to 0 (crushed, purple), with V marked middle grey, and a note that the values are linear light after the exposure, before the view transform."><br>
`false-colour.png` · `457a2dd7` · The bottle in the Full view with *Zones* on (`tools/l9-check.mjs`): each pixel painted with its exposure zone, zone V (middle grey) green, the clipped highlights red, and the legend with what the values are. The legend's frame is the interface's greys; the swatches are the palette.

<a id="c-light-meter"></a><img src="ui/light-meter.png" width="480" alt="The example bottle in the Full view with a dashed white and black rectangle over its body. A chip at the bottom reads Area 160 by 140, average plus 0.7 EV, zone VI, L 0.293, and a second line range 6.3 stops, minus 4.0 to plus 2.3 EV, with a Clear link."><br>
`light-meter.png` · `457a2dd7` · The light meter after dragging out an area over the bottle (`tools/l9-check.mjs`): the average in EV from middle grey and its zone, the luminance, and the range of the darkest and brightest points in stops.

#### L1 · The clear field

<a id="c-l1-clear-field"></a><img src="ui/l1-clear-field.png" width="480" alt="A sheet with three rows, BACKLIT, SILHOUETTE and ECLIPSE, each with two pictures. Before: in BACKLIT and SILHOUETTE a pale grey panel with straight sides and sharp corners fills the top of the frame over a dark floor, with three spheres or a perfume bottle standing in front of it; in ECLIPSE a white disc with a sharp edge sits behind the top of the bottle. After: the panels are soft pale ovals fading into the dark all round their sides and top, with no corners, cut only by the straight line of the floor's horizon at the bottom; the eclipse disc has a soft rim. The objects and their reflections are the same in both columns."><br>
`l1-clear-field.png` · `96a77f0a` · BACKLIT, SILHOUETTE and ECLIPSE before and after the clear field (`tools/clear-field-sheet.mjs`, the engine at 256 samples, 640 × 480 shown at half size, from a low, wide camera that has the panel in frame). The straight lower edge of the panel in the first two is the floor's horizon, not the light. For the verdict on the softness of the rim.

#### L8 · Fine control of a light

<a id="c-l8-light-linking"></a><img src="ui/l8-light-linking.png" width="480" alt="A sheet of four renders of the same still life, a gold cylinder on a red box with a white ball and a blue ball in front, under a dim grey world. Top left, before: the key light from the left lights everything, with soft shadows on a pale floor. Top right, after the key is linked to the cylinder and the white ball: the floor, the red box and the blue ball are dark, lit only by the dim world, while the cylinder and the white ball keep the warm key light and their shadows. Bottom left, diffuse 0 per cent: everything is dark except the highlights, a small bright reflection on the blue ball and a faint sheen on the cylinder. Bottom right, specular 0 per cent: the same bright floor and matte bodies as the first picture, with no highlight on the blue ball."><br>
`l8-light-linking.png` · `4297a472` · The key light of the GPU check's scenes (`linkNone`, `linkPart`, `linkNoDiffuse`, `linkNoSpecular`) as the engine renders it at 512 samples, denoised, 640 × 480 shown at half size (`tools/l8-sheet.mjs`): before and after linking the key to two parts, and its diffuse and specular weights at 0. For the verdict on how the linked light's bounce off the lit parts reads onto the dark ones.

#### E5b-2 · The floor's reflection in Fast, and the render region

<a id="c-fast-floor-reflection"></a><img src="ui/fast-floor-reflection.png" width="480" alt="The example bottle in Fast mode on a black mirror floor, the camera low. Under the bottle a faint, softly blurred upside-down image of it, its gold cap and its pale label, fades into the black floor."><br>
`fast-floor-reflection.png` · `7096b233` · The bottle on the mirror-floor set in Fast mode (`tools/region-check.mjs`): the scene drawn once more from the camera reflected about the floor, blurred by the floor's roughness and faded by its reflectance.

<a id="c-render-region"></a><img src="ui/render-region.png" width="480" alt="The example bottle in Fast mode with a white-edged rectangle over its body, with a handle at each corner and side midpoint. A small chip inside it at the bottom reads Region 678 × 364 px, Redraw, Whole frame."><br>
`render-region.png` · `7096b233` · The render region drawn on the viewport (`tools/region-check.mjs`): the rectangle with its eight handles and its chip, after dragging it out, moving it and resizing it.

#### M4 · The metals' edge tint

<a id="c-m4-metals"></a><img src="ui/m4-metals.png" width="480" alt="A sheet of 24 balls in four rows of six, each with its name under it, on a grey floor under a soft box. Rows one and two are anodised, brushed and polished aluminium, stainless and brushed steel and chrome, first as the catalogue had them (mid greys) and then now (a blue-grey anodised ball as before, light neutral aluminium, warm grey steels, a darker neutral chrome). Rows three and four are brass, copper, gold, titanium, cast iron and zinc, before and after: the old brass, copper and gold are more saturated (copper orange), the new ones softer (brass pale yellow, copper a dusky rose-brown, gold yellow-orange), titanium a neutral grey, and cast iron and zinc plating almost as before."><br>
`m4-metals.png` · `275c154b` · The twelve metals of the catalogue before and after M4 (`tools/metal-sheet.mjs`, the engine at 1024 samples, 256 px balls, a stop down): the hand-set colours with Schlick to white against the reflectivity and edge tint fitted from public tables of n and k, with Gulbrandsen's conductor Fresnel. For the verdict on their look.

#### N4 · Camera moves library

<a id="c-camera-moves"></a><img src="ui/camera-moves.png" width="320" alt="The Camera moves section of the Animation workspace's right panel, a narrow column. Below its title, a grid of fourteen cards of three to a row, each with a small icon and a name: Turntable, Three-quarter push-in, Pull-back reveal, Arc rise (chosen, white on black), Truck slide, Pedestal, Dolly zoom, Spiral up, Spiral down, Rack focus, Macro edge slide, Exploded view orbit, Crane, Whip pan. Under them the description of the arc rise, the fields Length (6 s), Angle (100 %) and Ramp (The move's own), and an Add at the playhead button. Then Handheld camera: the Shake preset (Medium) with its description, Intensity 100 %, Frequency 0.5 Hz, Seed 2, Length 6 s and an Add handheld button."><br>
`camera-moves.png` · `3b50a933` · The library with the arc rise chosen, over the example (`tests/n4-camera-moves-browser.test.ts` with `REPACKSHOT_SHOT`): the cards of the moves, the parameters of the chosen one and the handheld camera's.

#### N3 · Camera walk

<a id="c-camera-walk"></a><img src="ui/camera-walk.png" width="480" alt="The Animation workspace over the example bottle. A thin black curve through four white handles runs along the floor in front of the bottle. On the right, the animator's camera moves with Trace walk and Walk around next to Orbit, Push in, Rise and Pan, and under them the properties of the walk: Camera, Walk, four points 0.2 m long, the eye height with its Standing and Seated buttons and its value in millimetres, and the speed, 1.2 m/s. Below, the timeline with a bar that reads walks 0.2 m at 1.2 m/s."><br>
`camera-walk.png` · `41ec8108` · A walk traced with four clicks on the floor in front of the example bottle (`tools/camera-walk-check.mjs`): the curve and its points drawn in the viewport, the bar in the camera track and the walk's properties (eye height, speed; the gaze and the steps are under them).

#### G13 · The caustics on the GPU

<a id="c-gpu-caustics"></a><img src="ui/gpu-caustics.png" width="480" alt="Six rows of three pictures: GPU, CPU (rt) and their difference times ten. A glass ball on a floor with its bright focus and its shadow; a glass cylinder and a small ball with a line of light behind them; a chrome ball and a gold cylinder throwing light on the floor; a crystal ball with coloured fringes and a green tinted ball under a sun; milk in a glass box and an orange juice flask, lit through the glass; and a glass ball over a shadow catcher on a flat background. The first two columns look the same; the third is noise."><br>
`gpu-caustics.png` · `19daa72d` · Six of the scenes of G13, the GPU against the engine (`tools/gpu-check.mjs --only causticBall,causticCylinder,causticMetal,causticDispersive,causticMilk,causticCatcher --sheet`): the focus of a glass ball, a cylinder's line of light, light thrown by polished metal, dispersive and tinted glass, a medium lit through its glass wall and the caustics on a shadow catcher.

#### G14 · What an image asks for on the GPU

<a id="c-gpu-passes"></a><img src="ui/gpu-passes.png" width="480" alt="Eight rows of three pictures: GPU, CPU (rt) and their difference times ten. A cylinder, a box and two balls on a floor, shown as their albedo (flat colours), their normals (a blue floor and the balls shaded from pink to purple), their depth (white near the camera, fading to black behind), their alpha (white parts on black), the shadow they cast on the floor (white where the floor is dark), the light their surfaces reflect (the highlights of the cylinder and the balls), the light of the first group of lights and the light of the environment's group. The first two columns look the same; the third is black but for noise on the shadow, the reflection and the light.">
`gpu-passes.png` · `23c4c930` · Eight of the passes of an image, the GPU against the engine (`tools/gpu-check.mjs --passes --samples 2048 --size 120x90 --only lights --keys albedo,normal,depth,alpha,shadow,reflection,light1,light2,light3,light4 --sheet`): the albedo, the normals, the depth and the alpha, the passes of the ray through the centre of each pixel or of each sample; the shadow on the floor and the reflection, and the light of two of the light groups, which follow the image's own paths.

#### Y6 · Line drawing

<a id="c-line-drawing"></a><img src="ui/line-drawing.png" width="480" alt="The render window in its Line drawing mode. At the top the preview, a thin black line drawing of the example bottle on white: its outline, the rims of the collar and the cap, the label's edges, faint lines for what is behind. Below, the controls: Hidden lines (Faint, Dashed, Removed), Dark on paper or Light on dark, a transparent background switch, the visible and hidden line widths, heavier silhouette, and the edges drawn: CAD face borders, creases over 30 degrees. At the bottom Make line drawing."><br>
`line-drawing.png` · `cb77cad5` · The render window's Line drawing mode with the example bottle: its live preview (the visible edges and silhouette in black, the hidden ones faint), hidden lines, theme, line widths and which edges are drawn. It writes a PNG and an SVG.

#### Y9 · Material sheet

<a id="c-material-sheet"></a><img src="ui/material-sheet.png" width="480" alt="The Material sheet dialog, white. A title and a line saying one picture with a ball of each material is made. Rows, each with a drop-down or a field: Materials (used by the visible parts), Shape (sphere), Studio (neutral catalogue studio), Columns (4), Ball size in pixels (256), Gap in pixels (32), Under each ball (name), Title (empty), Background (white), Quality (fast) and File (PNG image). Under them the line 7 balls, the sheet is 1,184 by 682 px, and the buttons Make sheet and Cancel."><br>
`material-sheet.png` · `a541483f` · File ▸ Export ▸ Material sheet… with the example: where the materials come from, the shape of the ball, the studio, the grid, the lines under each ball, the title, the background, Fast or Full and PNG or PDF, with the count of balls and the sheet's size before anything is rendered.

<a id="c-material-sheet-result"></a><img src="ui/material-sheet-result.png" width="480" alt="A white sheet with seven balls in three rows of three, the last row with one, each rendered with its material and lit alike, with its name under it: Gloss ABS (dark grey, glossy), Metallic paint (blue-grey), Paper (matt light grey), Polished chrome, Gold, Backdrop and Set floor."><br>
`material-sheet-result.png` · `99196614` · A finished sheet of the example's materials, made by `tools/material-sheet-check.mjs` with the engine: Fast, 3 columns, 128 px balls, white background, names under the balls.

#### Y3 · Presentation mode

<a id="c-presentation-mode"></a><img src="ui/presentation-mode.png" width="480" alt="The example bottle, dark blue with a white label and a gold cap, on a grey floor filling the whole window. At the top left a small panel with Turntable and Reset view, at the top right an Exit button, and at the bottom a strip titled Variants with two chips, Shown (selected, white on black) and Hidden, each with a small picture. No panels, no toolbars."><br>
`presentation-mode.png` · `5ee0420c` · Presentation mode (`Shift P`) with two variants saved in the project: the product alone, full screen, and the strip of the variants (Shown is the one on view). Turntable and Reset view at the top left, Exit at the top right; all of it hides after three seconds without movement.

### v0.2.6 · 2026-12-12

What is inside a solid, the lights left, the camera and the effects, on the graphics card (G9, G10, G11, G12); composition guides in the viewport (Y5); the product page with its variants (Y1); the first-use guides.

#### First-use guides (owner's request, 2026-12-12)

<a id="c-first-use-physics"></a><img src="ui/first-use-physics.png" width="480" alt="The Physics workspace with the example bottle, dimmed, and a card in the middle: step 1 of 6, Start the simulation, with Skip guide, Back, Next and Don't show guides again. The physics bar's transport buttons are ringed."><br>
`first-use-physics.png` · `4d2c3874` · The first step of the Physics guide, which opens the first time the Physics workspace is entered: the transport bar is ringed and the card says what Start does, with *Next*, *Back*, *Skip guide* and *Don't show guides again*.

#### G12 · The effects on the GPU

<a id="c-gpu-effects"></a><img src="ui/gpu-effects.png" width="480" alt="Six rows of three pictures: GPU, CPU (rt) and their difference times ten. A gold cylinder and a red box cut through the middle with the front half removed and the cut capped; the same cut with a thin glass ball that is not capped and a floor slab that the cut leaves whole; the parts under 4000 specks of dust that glow when lit from behind; the parts under 1200 streaks of rain; a wet film, drops, dust and snow on two parts; and the visible floor under rain, dust and snow. The first two columns look the same; the third is noise."><br>
`gpu-effects.png` · `38cffcc9` · Six of the scenes of G12, the GPU against the engine (`tools/gpu-check.mjs --only sectionCut,sectionStudio,motes,rain,wetParts,wetFloor --sheet`): the section view with its caps and the studio it does not cut, dust with its forward lobe, rain, the weather on the parts and on the floor.

#### Y1 · The product page with its variants

<a id="c-viewer360-product-page"></a><img src="ui/viewer360-product-page.png" width="480" alt="An exported product page: a blue bottle on a light floor, with a row of three swatches at the top, Blue (chosen, in bold, with a black outline), Copper and Graphite, each with a round dot of its colour, and the viewer's buttons along the bottom: turn left, turn, turn right, Photo, zoom out, zoom in and full screen."><br>
`viewer360-product-page.png` · Y1 · The exported page with the picker of the variants and the Photo button (`tools/viewer360-page-check.mjs`). The pictures are drawn by the test, not the engine's.

<a id="c-viewer360-product-photo"></a><img src="ui/viewer360-product-photo.png" width="480" alt="The Photo of the Copper variant over the page: its still fills the window, a copper bottle on a light floor, with a Close button in the top right corner that has the focus."><br>
`viewer360-product-photo.png` · Y1 · The Photo of a variant, full size over the page; Escape, a click or the back gesture close it. The picture is drawn by the test.

#### G11 · The camera on the GPU

<a id="c-gpu-camera"></a><img src="ui/gpu-camera.png" width="480" alt="Six rows of three pictures: GPU, CPU (rt) and their difference times ten. The inside of a studio as a whole-sphere panorama; a 330 degree fisheye whose corners see nothing; a red box, a gold cylinder and two balls through a thin lens wide open with a six-bladed iris and out-of-focus lights; the same through a wide traced lens with its falloff; the same with a gold diffusion and a six-pointed star around the lights; and through a pane with rain and dust on it. The first two columns look the same, but in the filters' row, where the GPU's picture is grainier around the lights; the third column is noise."><br>
`gpu-camera.png` · `7f537df` · Six of the scenes of G11, the GPU against the engine (`tools/gpu-check.mjs --only equirect,fisheyeFull,iris,tracedWide,filters,drops --sheet`): a panorama, a fisheye, the thin lens, a traced lens, the effect filters and the front glass. The filters' row shows what is not on the card yet: the same halos and rays, grainier around the lights.

#### G10 · The lights left on the GPU

<a id="c-gpu-lights"></a><img src="ui/gpu-lights.png" width="480" alt="Four rows of three pictures: GPU, CPU (rt) and their difference times ten. A red box, a gold cylinder and two balls on a floor lit by three IES lights of three profiles; the same lit by two more profiles; the same under 120 small lights and about a hundred small glowing cubes; and under a ceiling that is not in the picture but whose shadow falls, with a polished ball and a glass ball that show it. The first two columns look the same; the third is noise."><br>
`gpu-lights.png` · `6c86183` · The four scenes of G10, the GPU against the engine (`tools/gpu-check.mjs --only ies,ies2,many,hidden --sheet`): IES profiles of every symmetry, 221 lights and emitting parts chosen by flux, and parts hidden to the camera.

#### G9 · What is inside a solid on the GPU

<a id="c-gpu-media"></a><img src="ui/gpu-media.png" width="480" alt="Five rows of three pictures: GPU, CPU (rt) and their difference times ten. A wax block, a white soap cylinder, a red translucent plastic ball and a small green jade ball on a floor; milk in a glass jar and orange juice in a glass flask; water in a glass jar and milk in a glass flask, each liquid inside its glass; a glass block with a turned cavity of water over red and blue stripes, a glass block with a gel prism and a milk ball inside it; wax behind a clear and a frosted pane, soap in a glass ball and a milk slab. The first two columns look the same; the third is noise."><br>
`gpu-media.png` · `854adaf` · The five scenes of G9, the GPU against the engine (`tools/gpu-check.mjs --only wax,milk,liquid,wedge,seen --sheet`): scattering media of every kind, behind glass walls, nested in their glass by priority and seen through glass.

#### Y5 · Composition guides

<a id="c-composition-guides"></a><img src="ui/composition-guides.png" width="480" alt="The app in dark theme with the example bottle framed in Fast mode: over the camera frame, thin grey guides — the thirds grid, the golden spiral curling in from the top right toward the bottle, and the two safe-area rectangles — with the Composition guides button of the view bar pressed."><br>
`composition-guides.png` · `7226d2eb` · Thirds, the golden spiral mirrored horizontally and the safe areas over the frame of the active camera, several guides at once (`tools/screenshot.mjs`, `?example=1&mode=fast&guides=thirds,spiral,fliph,safe`, dark).

### v0.2.5 · 2026-12-12

The native engine can be chosen in the Android app (a P11 fix).

No new screenshots in this version; what it brought and has no screenshot is in “No screenshot”.

### v0.2.4 · 2026-12-11

Windows on ARM packages (P12).

No new screenshots in this version; what it brought and has no screenshot is in “No screenshot”.

### v0.2.3 · 2026-12-11

Rain as drops (S3); the Android app renders with the native engine (P11).

#### S3 · Rain and dust on the set and on the lens

<a id="c-rain-drops"></a><img src="ui/rain-drops.png" width="480" alt="Three pictures of the example bottle in the rain, in a dark studio: lit from behind, the small drops glow at their rims; lit from the side, they are fine specks; from close, each drop has a round body and a thin tip pointing up."><br>
`rain-drops.png` · `73942f9` · The *Rain* preset as drops: backlit, lit from the side and from close (`tests/rain-drops-dump.test.ts`, then `rt`).

### v0.2.2 · 2026-12-04

Node materials and wear (G7), wood and fabric (G8) on the graphics card.

#### G7 · Node materials and wear on the GPU

<a id="c-gpu-programs"></a><img src="ui/gpu-programs.png" width="480" alt="Five rows of three pictures: GPU, CPU (rt) and their difference times ten. The three tyres on a ring, a box, a cylinder and a ball; four worn parts, with patina and dirt where one stands on another; a labelled cylinder, a scratched metal box, a marble ball and a leather ring; a dusty glass ball, checks, a metallic paint, a glaze and stripes; a box cut in bands with their shadow, a cylinder with glowing rings, a metal cylinder with a weighed bevel and steps with yellow edges. The first two columns look the same; the third is noise."><br>
`gpu-programs.png` · `d59c1ce` · The five scenes of G7, the GPU against the engine (`tools/gpu-check.mjs --only tyres,worn,graphs,graphs2,outputs --sheet`): node materials and wear, what is left ten times brighter is the noise of both.

<a id="c-gpu-project-tyre"></a><img src="ui/gpu-project-tyre.png" width="480" alt="The app in Full mode: the example bottle with its body in the old, cracked tyre and its cap in the new one; the meter reads Full, 256 samples, 3 seconds, GPU and the name of the card."><br>
`gpu-project-tyre.png` · `d59c1ce` · The catalogue's tyres on the example, in Full mode on the GPU: 256 samples in three seconds (`tools/gpu-project-check.mjs --only tyre`).

<a id="c-gpu-project-wear"></a><img src="ui/gpu-project-wear.png" width="480" alt="The app in Full mode: the example bottle with a metallic paint body, a gold cap and a plastic base, all three with an old wear: patina, pale patches and dirt; the meter reads GPU and the name of the card."><br>
`gpu-project-wear.png` · `d59c1ce` · An old wear on the body, the cap and the base of the example, on the GPU (`tools/gpu-project-check.mjs --only wear`).

#### G8 · Wood and fabric on the GPU

<a id="c-gpu-patterns"></a><img src="ui/gpu-patterns.png" width="480" alt="Six rows of three pictures: GPU, CPU (rt) and their difference times ten. A pine board with a bamboo cylinder, an ebony block, a walnut ball and a fibreboard ring on it; seven parts in linen, denim, satin, canvas, knit, felt and twill; an oak block of two noises and three worn parts of oak, linen and pine; the woods from close, the pine's knots with rings round them; the cloths from close, the denim's diagonal and the knit's stitches; a satin ball, a pine cylinder and a denim ball under one small lamp, each highlight stretched its own way. The first two columns look the same; the third is noise."><br>
`gpu-patterns.png` · `663745a` · The six scenes of G8, the GPU against the engine (`tools/gpu-check.mjs --only woods,cloths,grains,woodgrain,weaves,sheen --sheet`): wood and fabric as materials and as nodes, from product distance and from close.

<a id="c-gpu-project-wood"></a><img src="ui/gpu-project-wood.png" width="480" alt="The app in Full mode: the example bottle with a pine body, a walnut cap and a worn bamboo base; the meter reads GPU and the name of the card."><br>
`gpu-project-wood.png` · `663745a` · Pine, walnut and a worn bamboo on the example, in Full mode on the GPU (`tools/gpu-project-check.mjs --only wood`).

### v0.2.1 · 2026-12-04

Three tyres in the materials catalogue (M6).

#### M6 · Tyre materials

<a id="c-tyre-materials"></a><img src="ui/tyre-materials.png" width="480" alt="Three dark rubber rings on a grey floor, left to right: a nearly black one with a soft sheen, a matt one, and a greyer one with brown patches and pale stains."><br>
`tyre-materials.png` · `603c847` · The three tyres of the catalogue on a ring 630 mm across, as a tyre is: *new*, *used* and *old and cracked*, by the engine (`tests/tyre-rsb-dump.test.ts`, then `rt`).

<a id="c-tyre-materials-close"></a><img src="ui/tyre-materials-close.png" width="480" alt="Three balls 80 mm across, left to right: a black one with a soft sheen and a fine grain, a matt dark grey one, and a greyer one crossed by a jagged network of thin dark cracks."><br>
`tyre-materials-close.png` · `603c847` · The same three on a ball 80 mm across, sharp from front to back: the mould's stipple in the new one's highlight, the used one's matt skin, and the old one's ozone cracks.

### v0.2.0 · 2026-12-03

The GPU engine (G1 to G6), the 360° viewer (R2), output templates (R1), colour spaces (C3), the preloaded HDRI library, shadow and reflection passes and the light mixer (K8), focus stacking (O5), footage and sound in Video (N7) and wear everywhere (E7b).

#### G1 · The GPU tracer

<a id="c-gpu-cpu"></a><img src="ui/gpu-cpu.png" width="480" alt="Twelve rows of three pictures: GPU, CPU (rt) and their difference times ten. Plastics, metals, brushed metals, clear coats, several lights, a flat world, a cut-out with its shadow, a lens blur, an orthographic tall picture, rounded edges twice and the example bottle. The first two columns look the same; the third is noise.">
`gpu-cpu.png` · `9a57233` · The twelve scenes the GPU tracer is compared on (re-recorded in G3, with two of rounded edges), against the engine (`tools/gpu-check.mjs --sheet`): what is left in the third column, ten times brighter, is the noise of both.

#### G2 · CPU or GPU

<a id="c-gpu-setting"></a><img src="ui/gpu-setting.png" width="480" alt="The Settings window on Render engine, with the row Render with set to GPU; its line reads Graphics card: nvidia blackwell.">
`gpu-setting.png` · `95b8b09` · *Settings ▸ Render engine ▸ Render with* (`tools/gpu-choice-check.mjs`): the card found in this computer.

<a id="c-gpu-meter"></a><img src="ui/gpu-meter.png" width="480" alt="The example bottle in Full mode. The meter reads Full, 256 samples, GPU, nvidia blackwell, denoised; the status bar names the card too.">
`gpu-meter.png` · `95b8b09` · The example in Full mode on the GPU: 256 samples in about two seconds. Re-recorded in G3 (rounded edges).

#### G4 · The environment and the emitting parts on the GPU

<a id="c-gpu-environment"></a><img src="ui/gpu-environment.png" width="480" alt="Five rows of three pictures: GPU, CPU (rt) and their difference times ten. An HDRI with a window behind the parts, a sky with a low sun, a checked background image that fills the picture with a shadow on it, the same image whole with the background colour on its sides, and parts that glow. The first two columns look the same; the third is noise.">
`gpu-environment.png` · `70f0da3` · The five scenes of G4, the GPU against the engine (`tools/gpu-check.mjs --only hdri,sky,plate,fit,emitters --sheet`).

#### G5 · Images, labels and opacity on the GPU

<a id="c-gpu-textures"></a><img src="ui/gpu-textures.png" width="480" alt="Five rows of three pictures: GPU, CPU (rt) and their difference times ten. Parts with images in every projection and bumps, lines finer than a pixel beside a mirror, labels on a box, a cylinder and a ball, parts that are half there with their shadows, and images that glow. The first two columns look the same; the third is noise.">
`gpu-textures.png` · `9c1a857` · The five scenes of G5, the GPU against the engine (`tools/gpu-check.mjs --only images,mipmaps,labels,cutouts,glowing --sheet`).

<a id="c-gpu-images"></a><img src="ui/gpu-images.png" width="480" alt="The app in Full mode: the example bottle with a checked image around its paper and an oval label on the body. The meter reads Full, 256 samples, GPU, nvidia blackwell, denoised.">
`gpu-images.png` · `9c1a857` · A project with an image, a height map and a label, in Full mode on the GPU (`tools/gpu-project-check.mjs`).

#### G6 · Glass on the GPU

<a id="c-gpu-glass"></a><img src="ui/gpu-glass.png" width="480" alt="Three rows of three pictures: GPU, CPU (rt) and their difference times ten. A green glass block with a thin orange cylinder on it, a clear ball and a frosted one; half clear plastic, a frosted thin wall and a crystal ball on a grey background; glass with labels, images and bumps. The first two columns look the same; the third is noise.">
`gpu-glass.png` · `c2f2a5a` · The three scenes of G6, the GPU against the engine (`tools/gpu-check.mjs --only glass,glasses,bottle --sheet`).

<a id="c-gpu-project-glass"></a><img src="ui/gpu-project-glass.png" width="480" alt="The app in Full mode: the example bottle with a tinted glass body that carries an oval label, and a crystal cap. The meter names the graphics card.">
`gpu-project-glass.png` · `c2f2a5a` · A bottle of tinted glass with a label and a crystal cap, in Full mode on the GPU (`tools/gpu-project-check.mjs`).

#### K8 · Light groups, and the shadow and reflection passes

<a id="c-shadow-reflection-window"></a><img src="ui/shadow-reflection-window.png" width="480" alt="The Render window over the example bottle: format EXR, transparent background on, and in Passes the chips Alpha, Shadow and Reflection pressed, in EXR 32-bit float; the note names the three files.">
`shadow-reflection-window.png` · `5f4a0f5` · The passes row of the render window with the shadow and the reflection (`tools/shadow-reflection-check.mjs`).

<a id="c-shadow-reflection-layers"></a><img src="ui/shadow-reflection-layers.png" width="480" alt="Five pictures of the example bottle in a row: the transparent render, its cut-out in white on black, the shadow layer on white, the reflection on black, and the bottle with its shadow over a blue page.">
`shadow-reflection-layers.png` · `5f4a0f5` · What the passes are for, from the files themselves: the render, its cut-out, the shadow layer, the reflection, and the cut-out over the shadow over another page.

<a id="c-light-mix"></a><img src="ui/light-mix.png" width="480" alt="The Light mixer window over the example bottle: the picture on the left and, on the right, a slider each for Environment, Key, Fill and Rim at 1, the last three with a white colour swatch, and the group of each light.">
`light-mix.png` · `4aad903` · The light mixer just after rendering the groups of the example under a three-point setup (`tools/light-mix-check.mjs`).

<a id="c-light-mix-evening"></a><img src="ui/light-mix-evening.png" width="480" alt="The same window with Environment at 0.3 and Key at 2 in orange: the bottle and its label are lit by a warm light in a darker room.">
`light-mix-evening.png` · `4aad903` · The same render mixed: the environment at 0.3 and the key light doubled and warm, without rendering again.

#### O5 · Focus stacking

<a id="c-o5-stack-compare"></a><img src="ui/o5-stack-compare.png" width="480" alt="The example bottle three times, cut at its edges. Left, f/1.4 in one render: the cap, the collar and the label's edges are soft, the floor's horizon is a wide blur. Middle, f/1.4 as a focus stack of 16 shots: the bottle is sharp from the cap to the base and the horizon is still a wide blur. Right, f/32 in one render: the bottle is as sharp and the horizon is a hard line.">
`o5-stack-compare.png` · `9d870a6` · The same camera in one render at f/1.4, as a stack at f/1.4 and at f/32 (`tools/focus-stack-check.mjs --shots docs/ui`): the stack has the product sharp and keeps the background of the open lens.

<a id="c-o5-stack-inspector"></a><img src="ui/o5-stack-inspector.png" width="339" alt="The Focus stacking block of the camera, in the dark theme: the switch on, the note on what it is for, Sharp between with The product pressed, Shots with Automatic pressed, the line 31 shots from 526 mm to 611.7 mm and why, Merge by with Depth pressed, Keep the shots on, and the note that the viewport shows one shot.">
`o5-stack-inspector.png` · `9d870a6` · *Camera ▸ Focus stacking*: the range, the shots with the reason of their number, the merge and the shots kept.

#### E7b · Wear everywhere

<a id="c-wear-around"></a><img src="ui/wear-around.png" width="480" alt="Two renders of the same three red painted parts side by side: a block with rounded upright edges, a post standing on it and a bar lying in front. Left: only the sharp edges are worn, the joint is clean and the lying bar has dust on none of its sides that face up. Right: the rounded edges are bare metal too, there is dirt round the foot of the post and the lying bar is dusty on top.">
`wear-around.png` · `2fd76e9` · The same wear as v0.1.34 drew it and with *Follow the scene* (`tests/e7b-wear.test.ts`, the real `rt.wasm`, 256 samples): modelled fillets, the joint between two parts, and dust on a part that was turned.

<a id="c-wear-fast-variants"></a><img src="ui/wear-fast-variants.png" width="480" alt="The example bottle in Fast mode with all its parts in Copper under the basic Weathered: green patina in blotches that differ between the cap, the collar, the body and the base. The Wear section is open at the right.">
`wear-fast-variants.png` · `2fd76e9` · One worn material on the five parts of the example bottle in *Fast* mode (`tools/wear-check.mjs --only scene`): each part draws its own variant.

#### N7 · Footage and sound from outside

<a id="c-video-media"></a><img src="ui/video-media.png" width="480" alt="The Video workspace in the dark theme. Footage, From outside: voice-over.wav, music-bed.wav, packaging.png and workshop.mp4. The monitor shows a bottle. The inspector edits the music: start, from, to, volume 60 %, fades of 1 and 2 s. On the track a film and a still with a cross dissolve, the music with its waveform, hatched past the end, and a voice on the second sound track.">
`video-media.png` · `63aa188` · A film with its own sound, a still, music and a voice brought in from outside (`tools/video-media-check.mjs`; the files are made by the check from two pictures of this gallery).

#### R1 · Output templates for shops and marketplaces

<a id="c-output-templates"></a><img src="ui/output-templates.png" width="480" alt="The Render window with the row Output for: chips in General and Shops, with Transparent cut-out, Story 9:16 and Amazon, main image pressed. Under them what each makes, that Amazon’s meets its page and Source: sell.amazon.com, read on 2026-12-03. The foot reads 3 outputs."><br>
`output-templates.png` · `1bf7a08` · *Output for* with three templates chosen (`tools/output-templates-check.mjs`): one job each, and where the numbers of the shop come from.

<a id="c-output-results"></a><img src="ui/output-results.png" width="480" alt="Three pictures of the example bottle side by side: square on pure white, square and transparent over a checker, and a tall one on the dark background of the scene. In each the bottle is centred and large."><br>
`output-results.png` · `1bf7a08` · The three files of that choice, rendered at once by the engine: the white of a shop, the cut-out and the story, each framed by itself from the same camera.

#### C3 · Colour management: ICC profiles and the output colour space

<a id="c-render-colour-space"></a><img src="ui/render-colour-space.png" width="480" alt="The render window with TIFF at 16 bits and, under the format, the row Colour space set to Adobe RGB (1998) compatible; its note says that the file has the colours on the screen, that it is opened with a program that reads profiles and that it adds no colour outside sRGB.">
`render-colour-space.png` · `d66bb36` · *Render… ▸ Colour space* (`tools/colour-check.mjs`): a 16-bit TIFF compatible with Adobe RGB (1998), with its profile in the file.

#### R2 · 360° viewer to export

<a id="c-viewer360-window"></a><img src="ui/viewer360-window.png" width="480" alt="The render window in its third mode, 360° viewer: 12 views per turn, 2 heights 25 degrees apart, the product turns, JPEG pictures, turns by itself, English, also one HTML file; below, the size, and the summary 24 views, 480 by 270.">
`viewer360-window.png` · `b4f26da` · The render window's *360° viewer* mode (`tools/viewer360-check.mjs`).

<a id="c-viewer360-done"></a><img src="ui/viewer360-done.png" width="480" alt="A small window over the example bottle: 360° viewer saved, the two files in Downloads, how to put it on a web page and the code of the iframe, with Copy and Close.">
`viewer360-done.png` · `b4f26da` · After the export: the files and the iframe to paste in the shop's page.

<a id="c-viewer360-page"></a><img src="ui/viewer360-page.png" width="480" alt="A plain web page titled Bottle with the viewer in it: the bottle seen from its back, rendered by the engine, and eight white buttons along the bottom: left, play, right, up, down, zoom out, zoom in and full screen.">
`viewer360-page.png` · `b4f26da` · The exported viewer inside a web page, half a turn round (480 × 270, 24 samples a view).

#### No phase — Preloaded HDRI library (owner's request, 2026-12-02)

<a id="c-env-hdri-library"></a><img src="ui/env-hdri-library.png" width="480" alt="Environment with HDRI file chosen: the Library strip with eight 2:1 panoramas (hard light, soft light, window studio, loft, hall, room, day sky, sunset), the licence note Poly Haven, CC0, the Load HDRI… button, and under it the loaded hard-studio.hdr at 2 048 × 1 024."><br>
`env-hdri-library.png` · `2466354` · *Environment ▸ HDRI file* with the library that ships: eight Poly Haven panoramas, all CC0, one click away; the note says the licence and each preview's tooltip names the author. `tools/hdri-library-check.mjs`.

### v0.1.34 · 2026-12-03

An effect's animation from the Physics workspace (WS5), the image adjustments applied (E5b-2a), visible wear (E7) and product variants (V1).

#### V1 · Product variants

<a id="c-variants"></a><img src="ui/variants.png" width="480" alt="The example bottle in Fast mode with its body in copper. The left panel is on its fifth tab, Variants: the button Save this look as a variant, and two rows, Blue (Changes 1 part(s)) and Copper (On the scene, highlighted), each with buttons to take the look of the scene, rename and delete. At the foot: A variant keeps the material of every part and what is hidden. Render one, or all of them, from the render window."><br>
`variants.png` · `cd24a54` · Two variants of the example bottle (`tools/variants-check.mjs`): the one it comes as and one with the body in copper, which is on the scene. A click on *Blue* would change one part. Re-recorded in V1b (v0.2.0): each row has its picture.

#### E7 · Visible wear

<a id="c-wear"></a><img src="ui/wear.png" width="480" alt="The example bottle in Full mode after some 160 samples with its Body selected and the Wear section open: the basic Workshop pressed, Amount 0.8, Worn edges 0.6, Scratches 0.6, Fingerprints and smudges 0.4, Dust 0.2, Dirt in crevices 0.8, Patina and rust 0.2. The blue body shows pale blotches of patina, dust on its shoulder and duller patches; the label, the collar and the gold cap are clean. The note at the top of the section says wear is drawn in Full mode and in the render."><br>
`wear.png` · `64b1966` · The body of the example bottle under the basic *Workshop*, drawn by the Full viewport (`tools/wear-check.mjs`): the wear is a graph over the material that the engine runs point by point.

<a id="c-wear-sheet"></a><img src="ui/wear-sheet.png" width="480" alt="A sheet of nine rows by nine columns of small renders, each a box with a cylinder standing on it and a sphere in front. Rows: chrome, brushed aluminium, copper, red car paint, black gloss ABS, oak, clear glass, leather and denim. Columns, the nine basics of the wear: Fresh from the factory, Showroom, Handled, Scratched, Dusty, Workshop, Weathered, Aged, Everything at once. The first column is clean; dust lies on the tops in Dusty; the copper turns to verdigris from Weathered on; the paint shows bare metal on the box's edges."><br>
`wear-sheet.png` · `64b1966` · The wear sheet (`tests/e7-wear-sheet.test.ts`, the real `rt.wasm`, 96 samples a cell): nine library materials under the nine basics. It is what the numbers of the look are judged on.

#### E5b-2a · The image adjustments applied

<a id="c-image-adjustments"></a><img src="ui/image-adjustments.png" width="480" alt="The example bottle in Full mode after some 200 samples, with the scene inspector scrolled to the Image section: Glow 0.6, Sharpen 0.3, Saturation 0, Contrast 0.2, Vignette 0.55. The gold cap's highlight has a soft halo, the picture's corners are darker inside the camera's frame, and the note under the sliders says they are drawn in Full mode and written into every render, and that Fast mode does not show them."><br>
`image-adjustments.png` · `54fd572` · The five adjustments of *Scene ▸ Image* drawn by the Full viewport (`tools/image-finish-check.mjs`): glow around what is brighter than white, a little sharpening and contrast, and a vignette whose corners are the camera frame's. Re-recorded in E5b-2b (v0.2.0): the note under the sliders.

#### WS5 · An effect's animation, from the Physics workspace

<a id="c-physics-recording"></a><img src="ui/physics-recording.png" width="480" alt="The Physics workspace after a run of the example bottle's five parts, stopped after 1 s of simulated time. Under the physics bar, the Recording row: a play button, a slider at 0.08 s, 1 s · 25 frames · 5 bodies, and Render animation… at its right. Below it the actions for the selection and the table with the five bodies; in the scene tree every part has falls as simulated · 1 s under it."><br>
`physics-recording.png` · `080fb59` · The simulation of the bottle's parts as the run left it recorded (`tools/physics-workspace-check.mjs`): the *Recording* row plays it, moves through it and renders it as an animation. The parts are thrown apart because they overlap in the example, and the simulator pushes overlapping bodies away.

### v0.1.33 · 2026-12-02

The workspaces of the top bar (WS1), the product animator (WS2), the Video workspace (WS3) and the Physics workspace (WS4).

#### WS1 · The workspaces of the top bar

<a id="c-workspaces"></a><img src="ui/workspaces.png" width="480" alt="The Animation workspace with the example bottle: the top bar with the tabs Render, Animation (selected), Physics and Queue left of undo and redo, then Fast · Full and Denoise, search, the guide and, last, Render…; the scene panel, the viewport and the inspector; and under them the timeline of the hero sequence, with the tree of what is animated, the camera track, the bars and the presets. No bar under it but the status bar."><br>
`workspaces.png` · `8a51b5a` · The *Animation* workspace (`tools/workspaces-check.mjs`), with the timeline's top edge dragged up: the tabs of the top bar change the workspace, each with the window to itself (the timeline here; the physics bar in *Physics*; the queue and the history over the whole window in *Queue*), and *Render…* is the last control of the bar. The bar that sat under the viewport is gone.

#### WS2 · The product animator and the project's results

<a id="c-animator"></a><img src="ui/animator.png" width="480" alt="The Animation workspace with the example bottle's cap swung open about a hinge on its back edge, the hinge line and the arc of its swing drawn over it. On the right, the product animator: the quick moves (Fade out, Fade in; Turntable, Explode, Assemble; Orbit, Push in, Rise, Pan; More kinds…) and under them the properties of the animation, Cap · Hinge, with Angle −90°, Axis X pressed, Hinge on with one of nine places filled, and Open the other way. Below, the timeline with the bar opens 90° · 2 s · smooth, the playhead at its end, and the empty box of the project's results."><br>
`animator.png` · `fe3fd69` · The cap of the example bottle opened with one click on *Open* (`tools/animator-check.mjs`), the playhead at the end of its bar: the hinge sits on the edge the animator guessed, the viewport draws its line and the swing, and the properties place it on another edge with the grid of nine places.

<a id="c-project-results"></a><img src="ui/project-results.png" width="480" alt="The same workspace after rendering: the box of the project's results, at the right of the timeline, lists one video, Untitled_Camera 1_0001.webm, 0.5 s · 12 frames · 160 × 90, and plays it in its monitor above the list; its thumbnail is also the last result in the top bar."><br>
`project-results.png` · `fe3fd69` · A 12-frame video rendered by the engine from the Animation workspace (`tools/animator-check.mjs`): it lands in the project's results, where a click plays it.

#### WS3 · The Video workspace

<a id="c-video-workspace"></a><img src="ui/video-workspace.png" width="480" alt="The Video workspace, the fourth of five tabs. Left, the footage: an image and a video of the project, each with a plus to add it. Centre, the monitor with the example bottle in the middle of a cross dissolve and the title Example bottle over it, and under it the transport, 0:01.00 of 0:01.40, frame 25, 160 × 90 at 24 fps. Right, the inspector of the selected clip: From, To, Speed, Reverse, Fit, and Transition in, Cross dissolve, 0.2 s. Below, the track: Split, Duplicate, Delete, Title, the zoom, 3 clips · 1.4 s · 34 frames and Export video; the ruler, three clips with the last one hatched where it shares its start with the one before, and the title in its lane."><br>
`video-workspace.png` · `a647b7e` · An edit made by `tools/video-edit-check.mjs` from footage it rendered: a video, an image and the video again, the last brought in with a cross dissolve, a title over them, the playhead in the middle of the dissolve. *Export video* writes the file and adds it to the footage.

#### WS4 · The Physics workspace

<a id="c-physics-workspace"></a><img src="ui/physics-workspace.png" width="480" alt="The Physics workspace with the example bottle and its Cap selected. Right, in place of the inspector: Behaves like, eight presets with Rubber pressed, From the material, and the Physics section with the role Dynamic, Density 1,100 kg/m³, Friction 0.9, Bounciness 0.8 and Drop. Below the viewport: Start, Pause, Stop, Reset and Stopped; Start simulates: 1 dynamic part; the selection Cap with Drop, Drape over the part, Simulate as cloth, Convert to liquid and Convert to liquid source; and the table: Bodies 1, Cap · Rubber, 1,100 kg/m³, 0.9, 0.8; Cloth 0; Liquids 0; 6 parts stay still, and the floor."><br>
`physics-workspace.png` · `abdc83c` · The Cap made a dynamic body that behaves like rubber (`tools/physics-workspace-check.mjs`): the preset pressed in the panel, its three numbers in the Physics section under it, and its row in the table of what takes part in the simulation. Re-recorded in v0.1.34 (WS5): the dock now has the *Recording* row, here saying that nothing is recorded yet.

### v0.1.32 · 2026-12-02

Liquid sources (S7b) and cloth from the material (S9c).

#### S7b · Liquid sources: flow, pressure and a tap that pours

<a id="c-liquid-source"></a><img src="ui/liquid-source.png" width="480" alt="The example bottle in Fast with its cap turned into a source of water pointing up, paused at one simulated second: drops outlined in white rise over the gold cap and fall around the bottle onto the floor; the tree shows Cap still there and Cap (Water) with its clip flows as simulated; the Liquid section says Water, Flow 6 L/min, Pressure 0.5 kPa, Direction Up, Cone 25°, Runs for 1.5 s, Leaves at 1 m/s as a jet 11.3 mm across, particle size 3.76 mm automatic, Recorded 25 frames of 1,883 particles, Pours from the tip of Cap; the physics bar says Liquid: 1,883 particles, Paused."><br>
`liquid-source.png` · `d76d671` · The example's *Cap* ▸ *Convert to liquid source* ▸ *Water*, then flow to 6 L/min, direction *Up*, a cone of 25° and 1.5 s, and *Start*, paused at one simulated second (`tools/s7-check.mjs --only source`): the cap stays in the tree and *Cap (Water)* pours from its tip; the Liquid section has the source's fields and says what they give (*Leaves at 1 m/s as a jet 11.3 mm across*). The water is selected, so *Fast* outlines it; unselected it is the preview's clear glass.

#### S9c · Cloth for any material, and from the material itself

<a id="c-cloth-material"></a><img src="ui/cloth-material.png" width="480" alt="A plane wearing Denim under a white box, the plane selected. Its Material section, scrolled to the end, shows the Physics block: Simulate physics switched on, The 1 part(s) that wear this material are cloth: they fold and drape with Start in the physics bar, Moves like Denim · 400 g/m², Weight 400 g/m², Stiffness 1 ×, Folds 0.3 ×, and the link Anchors, thickness and the rest: Physics."><br>
`cloth-material.png` · `89fb1e1` · A plane given *Denim* from the catalogue, then *Simulate physics* in its Material section (`tools/cloth-material-check.mjs`): the part is cloth, the block says how many parts it speaks for and how the cloth moves (the fabric, its weight, its stiffness and how easily it folds). A hard material has no such block; its parts become cloth with *Simulate as cloth* in the part menu. Re-recorded in v0.1.33 (WS4): the switch no longer opens the Physics workspace, so the scene is in the Render workspace, with nothing under the viewport.

### v0.1.31 · 2026-12-02

The missing files of a model in the import sheet.

#### No phase · Missing files in the import sheet (reported on 2026-12-02)

<a id="c-import-missing-files"></a><img src="ui/import-missing-files.png" width="440" alt="The import sheet of quad.obj chosen alone, light theme, English: under the summary a box Missing files: 1 lists quad.mtl, says the model names these files and they did not come with it, and offers Choose files… and Ignore."> <img src="ui/import-missing-files-dark.png" width="440" alt="The same sheet in the dark theme and in Spanish: Archivos que faltan: 1, quad.mtl, Elegir archivos… and Ignorar."><br>
`import-missing-files.png`, `import-missing-files-dark.png` · `b995f7a` · A model chosen without the files it names: the sheet lists them under *Missing files*, with *Choose files…*, *Ignore* and, on the desktop, *Search a folder…* (the browser, where these were taken, has no folder search). What is found goes with the model, which is read again with it. `tools/missing-files-check.mjs`.

### v0.1.30 · 2026-12-01

The command line and MCP in Settings (P8b).

#### P8b · CLI and MCP in Settings

<a id="c-settings-cli-mcp"></a><img src="ui/settings-cli-mcp.png" width="720" alt="Settings, section CLI and MCP: the command line of this copy with its path and rt's, Node.js 22 found, a render command and Claude Code's mcp add command, each with Copy, under the blocks Command line and MCP for assistants."><br>
`settings-cli-mcp.png` · `119ab1d` · *Settings ▸ CLI and MCP* in the desktop application of a Linux portable folder: where `repackshot-cli` and `rt` are, the Node.js found, and the commands with this computer's paths, each with *Copy*; below the capture, the JSON for Claude Desktop and other MCP clients and the link to `docs/CLI.md`.

### v0.1.29 · 2026-12-01

Native files of other programs say what to export (I4); Repackshot on an Android tablet (P9).

#### I4 · Import fidelity and native files

<a id="c-import-native-solidworks"></a><img src="ui/import-native-solidworks.png" width="720" alt="The empty viewport after dropping bracket.SLDPRT: under Drop a model here the message says it is a SolidWorks file Repackshot cannot read, and to save it in SolidWorks as STEP (AP214) or IGES and import that, since every part, face and colour comes through; the same message in a toast."><br>
`import-native-solidworks.png` · `2002613` · A SolidWorks part dropped on the window: instead of "not a model file", the program it comes from and the export that brings it in whole (STEP AP214 or IGES). Blender, Nomad, SketchUp, Fusion and the other programs whose own files are not read name their best export the same way.

#### P9 · Android tablets

<a id="c-android-tablet"></a><img src="ui/android-tablet.png" width="720" alt="Repackshot at an Android tablet's size, 1280 by 800, with the example bottle loaded and turned by a finger; a toast says Saved untitled.repack."><br>
`android-tablet.png` · `e48c8df` · The interface as the Android tablet app shows it (1280 × 800, touch only), in the same Chromium as the app's WebView: the example bottle turned with one finger and the project saved from the menu with taps, to *Downloads/Repackshot* through the app. `tools/tablet-check.mjs`.

### v0.1.28 · 2026-10-23

Cloth's second round (S9): the cap under silk, Cusick's drape tester; liquids (S7); water that reads as water (S3g), which re-records, without changing place, `rain-organic.png` (S3f) and `physics-inspector.png` (U16).

#### S9 · Cloth with real physics

<a id="c-cloth-cap"></a><img src="ui/cloth-cap.png" width="720" alt="A close up render of the top of the example bottle's cap under a sheet of silk: the cloth rounds over the cap's rim without the rim showing through it."><br>
`cloth-cap.png` · `1fa3b98` · The cap of the example bottle under silk, close up, rendered by the engine (*Full*): the cloth's surface keeps the cap's rim under it at its thickness (the first round's sheet, before v0.1.23, showed the rim through the silk between its vertices). `tools/cloth-sheet.mjs` and `tools/cloth-check.mjs`.

<a id="c-cloth-cusick"></a><img src="ui/cloth-cusick.png" width="960" alt="Four discs of fabric seen from straight above, each held on a smaller support and hanging over its edge: silk in thirteen narrow waves, linen and denim in six broad ones, thick leather almost flat with six shallow ones; each captioned with its drape coefficient and nodes."><br>
`cloth-cusick.png` · `1fa3b98` · Silk, linen, denim and thick leather on Cusick's drape tester (a 300 mm disc held on a 180 mm one, BS 5058), from straight above, as the engine's test drapes them, with their drape coefficients (0.19, 0.67, 0.76, 0.88) and nodes (13, 6, 6, 6). `tools/cloth-sheet.mjs` and `tools/cloth-check.mjs`.

#### S3g · Water that reads as water

<a id="c-rain-bottle"></a><img src="ui/rain-bottle.png" width="480" alt="Close on the example bottle's painted body after 10 s of the default rain: round drops of different sizes, scattered, a few small clear ones, the white paper label at the right edge, and a white scale bar of 5 mm at the bottom left."><br>
`rain-bottle.png` · `432216f` · The example bottle's painted body (wetting as paint) at 10 s of the default *Rain* with *On the parts*, square-on and 30 mm across (the bar is 5 mm at the surface), rendered by the native engine from the run the page records (`tests/water-dump.test.ts`): the drops that ran down it left their trail and no line of beads behind them (S3f's rivulet left dotted lines here), each drawn the size of its contact with the surface. `tools/water-sheet.mjs --bottle-shot`.

#### S7 · Liquids

<a id="c-liquid-pour"></a><img src="ui/liquid-pour.png" width="480" alt="The example bottle in Fast with its cap converted to honey, paused at one simulated second: a glossy, lace-edged coat of liquid over the bottle's top and shoulders; the tree shows Cap hidden and Cap (Honey) with its clip flows as simulated, the inspector's Liquid section says Honey, viscosity 10,000 mm²/s, particle size 1.54 mm automatic, recorded 25 frames of 3,826 particles; the physics bar says Liquid: 3,826 particles, Paused."><br>
`liquid-pour.png` · `c0bb8fe` · The example's *Cap* ▸ *Convert to liquid* ▸ *Honey* from the scene tree, then *Start* in the physics bar, paused at one simulated second (`tools/s7-check.mjs --only pour`): the cap is hidden and *Cap (Honey)* flows over the collar and the bottle's shoulders in *Fast*, its surface rebuilt by marching cubes every frame; the Liquid section says the preset, its motion, the automatic particle size and what the run recorded, and the timeline row says the clip *flows as simulated*; under the material's name, U16's pointer says *Physics: Liquid · no rain, dust or snow stays on it*. *Fast* draws the honey with the preview's glass (grey-gold against the dark studio), not the render's colour (S7).

<a id="c-liquid-sheet"></a><img src="ui/liquid-sheet.png" width="480" alt="A contact sheet of ten renders of a clear cylindrical glass on a grey floor, each with a liquid settled in its bottom third: water, oil (yellow), honey (amber), milk (white), gel (pale blue), syrup (dark amber), orange juice (opaque orange), red wine (nearly black at this depth), water a quarter of a second into the pour (splashing), and water without priorities; under each, its particles, simulated time, the surface's volume over the poured volume and the render's samples."><br>
`liquid-sheet.png` · `8d7c358` · The liquids sheet (`rt --liquid-sheet out`, captured with `tools/s7-check.mjs --only sheet`): each preset poured into the example glass from a 40 × 40 × 55 mm block (5,400 particles at 2.5 mm, 2 s simulated), rendered with the glass at priority 2 over the liquid at 1 (nested dielectrics) and denoised; then water a quarter of a second into the pour, and water at rest without the priorities (its contact with the glass as against air). The captions give the rendered surface's volume over the poured one (0.999 to 1.017 at rest). The looks and motions are ◆ for the verdict: red wine's absorption of 6 mm makes a glass of it nearly black (S7).

### v0.1.27 · 2026-10-20

The update window completed: what changed, the section's own options, Skip this version.

No new screenshots in this version; what it brought and has no screenshot is in “No screenshot”.

### v0.1.26 · 2026-10-20

A window asks about a newer version at startup.

No new screenshots in this version; what it brought and has no screenshot is in “No screenshot”.

### v0.1.25 · 2026-10-20

The connection test's result stays, a project file opens at startup, *Open project* in the empty state.

No new screenshots in this version; what it brought and has no screenshot is in “No screenshot”.

### v0.1.24 · 2026-10-19

API presets, the connection test, the partial image on stop, the render shortcuts.

No new screenshots in this version; what it brought and has no screenshot is in “No screenshot”.

### v0.1.23 · 2026-10-19

Dust motes, moving parts, the studio floor and the set's fine samples (S3e); the physics of each part in one place (U16). Cloth (S9).

#### S3e · Dust motes, moving parts, the studio floor and the set's fine samples (simulation)

<a id="c-physics-rain-floor"></a><img src="ui/physics-rain-floor.png" width="480" alt="The example bottle in Fast with its set's backdrop and floor switched off, in the rain with a 3 m/s wind and On the parts switched on, paused at 2 s: the dark studio floor mottled with wet spots in a square around the bottle, drops as caps on the bottle; the physics bar says Parts: 1,000 drops, 0 drips, 32 in the air; the status bar, Rain on 5 parts."><br>
`physics-rain-floor.png` · `5fda2be` · The example's rain with a 3 m/s wind and *On the parts* switched on, with the set's backdrop and floor switched off so the rain reaches the studio floor, paused at 2 simulated seconds (*Parts: 1,000 drops · 0 drips · 32 in the air*): *Fast* draws the studio floor's cells where the rain wet them, in the square under the effect's region around the bottle (S3e ◆2, ◆3), darker and glossier than the dry floor, and the drops on the bottle as caps. `tools/s3e-check.mjs --only floor`.

<a id="c-rain-moving"></a><img src="ui/rain-moving.png" width="960" alt="Six frames of a red box falling under rain next to a grey block on a light grey floor, at 0, 0.15, 0.25, 0.35, 0.5 and 2 s: at 0 s the box is in the air and dry; from 0.15 s it lies by the block, its top and sides speckled with drops like the block's; at 2 s both tops carry larger beads."><br>
`rain-moving.png` · `112c98e` · The S3e moving scene (`rt_phys::example::moving_scene_at`) rendered by the native engine at 0, 0.15, 0.25, 0.35, 0.5 and 2 s: the drop scene's box is a *Dynamic* part, which the engine steps with its body's poses, and it gets wet where it is: dry as it starts to fall, wet on its top and its sides once it has landed by the static block, the drops grown into beads at 2 s; the rain falls at 6.5 m/s with a 0.6 m/s wind across (S3e ◆1, ◆9). `tools/s3e-strip.mjs`.

<a id="c-rain-floor"></a><img src="ui/rain-floor.png" width="960" alt="Four frames of a dark bottle, a red plate leaning at an angle and a grey ledge in the air over a light studio floor in the rain, at 1, 3 and 5 s: the floor darkens and is speckled with drops, except a dry patch under the ledge and a pale dry shadow of the bottle's side; the last frame, close on the dry patch under the ledge, with the bright drips that fell on it."><br>
`rain-floor.png` · `112c98e` · The S3e floor scene (`rt_phys::example::s3e_scene_at`) rendered by the native engine at 1, 3 and 5 s: the studio floor as a shadow catcher gets wet where the rain reaches it (darker, the drops on it as wet spots, S3e ◆4, ◆5, ◆6), stays dry under the ledge and on the side the wind keeps from the bottle, and the plate's drops run down its sloping side edge to gather at its lowest corner, dark at 5 s (◆10); the last frame, close on the dry patch under the ledge at 5 s, with the drips that fell from it. `tools/s3e-strip.mjs`.

<a id="c-dust-motes"></a><img src="ui/dust-motes.png" width="960" alt="Four frames of a dark glass bottle on a large light card under a dust cloud: at 30 and 120 s, the card and the bottle's foot covered with small bright grains, the side out of the dust's way clean; the last two, close on the edge of the dust's shadow on the card at 120 s, a coarse staircase of steps without the fine samples and a fine 2 mm sawtooth with them."><br>
`dust-motes.png` · `112c98e` · The S3e dust scene (`rt_phys::example::dust_scene_at`) rendered by the native engine: the bottle on a 700 mm card of the set under a dust cloud at 30 and 120 s, with the motes (grains of dust the engine scatters where the dust is thick, S3e ◆8); then close on the edge of the dust's shadow on the card at 120 s, coarse (the card's own samples: steps of about 7 mm) and with the fine samples (2 mm where the edge crosses, ◆7), where a 2 mm sawtooth remains. `tools/s3e-strip.mjs`.

#### U16 · The physics of each part in one place

<a id="c-physics-inspector"></a><img src="ui/physics-inspector.png" width="340" alt="The inspector of the example bottle's Body in the dark theme: the Material card with Metallic paint and, under its name, the underlined line Physics: Static · gets wet as Paint; its parameters; Textures, Wear and Part folded; the Physics section with the subhead Motion (the role under its label with Static, Dynamic, Cloth and Liquid, Static pressed, the line Stays where it is: things fall onto it and the weather settles on it, Friction and Bounciness) and the subhead Weather (Gets wet and Gets dust and snow on, Surface From the material (Paint), the line Drops start to run at about 4.2 mm across on a vertical face, and the note Nothing in the scene leaves rain, dust or snow on the parts: switch On the parts on in an effect, with the button Edit Rain)."><br>
`physics-inspector.png` · `1de5766` · The example bottle's *Body* (metallic paint, which wets as *Paint*: re-recorded in v0.1.28, S3g, which corrected the family of a clear-coated paint; U16 recorded it wetting as *Metal*) with a *Rain* whose *On the parts* is off: under the material's name, the pointer *Physics: Static · gets wet as Paint* (a click opens the section); the *Physics* section in its two groups, **Motion** (the role, the line that says what it does, and the fields a static part uses, friction and bounciness, ◆5) and **Weather** (*Gets wet*, *Gets dust and snow*, *Surface* naming the material's family, *Drops start to run at about 4.2 mm across on a vertical face*, computed with the engine's formula, ◆3), and the note that nothing leaves rain, dust or snow on the parts, with *Edit Rain*. `tools/u16-check.mjs`.

<a id="c-physics-drawer-summary"></a><img src="ui/physics-drawer-summary.png" width="960" alt="The physics drawer above the bottom bar, stopped: Start, Pause, Stop and Reset, the state Stopped, and the line Start simulates: 1 dynamic part · rain on 6 parts (1 stays dry), above the note on how to start."><br>
`physics-drawer-summary.png` · `1de5766` · The physics drawer, stopped, with the rain *On the parts*, the *Body* Dynamic and the *Cap* kept dry: the line *Start simulates: 1 dynamic part · rain on 6 parts (1 stays dry)*, from the scene as it is (the five parts of the bottle and the set's pieces; ◆4). `tools/u16-check.mjs`.

#### S9 · Cloth with real physics

<a id="c-cloth-drape"></a><img src="ui/cloth-drape.png" width="960" alt="Two viewports in Fast side by side: a white box on the floor, and the same box after Drape over the part, a sheet of cloth at rest over it, flat on its top and hanging in soft folds down its sides."><br>
`cloth-drape.png` · `87fe497` · *Drape over the part* on a box, before and after: a sheet of fine cotton laid over it falls, folds over its edges and settles by itself, drawn in *Fast* from the recorded frame. `tools/cloth-check.mjs`. *(re-recorded in v0.1.28: S9's second round)*

<a id="c-cloth-bar"></a><img src="ui/cloth-bar.png" width="960" alt="The physics bar while the cloth runs: Simulated 1.29 s, Cloth: 1,089 vertices, Running."><br>
`cloth-bar.png` · `87fe497` · The physics bar while the cloth runs: the simulated time and *Cloth: 1,089 vertices*, the vertices the simulator moves. `tools/cloth-check.mjs`. *(re-recorded in v0.1.28: S9's second round, its slower step)*

<a id="c-cloth-inspector"></a><img src="ui/cloth-inspector.png" width="320" alt="The inspector's Physics section with the role Cloth: Fabric Fine cotton · 120 g/m², Weight, Stiffness, Thickness, Anchors None, Top edge or Box, Pressure disabled for an open cloth, Self-collision, Keep area, Resolution with what it makes now, Face, and the Start and Drape over the part buttons."><br>
`cloth-inspector.png` · `87fe497` · The *Physics* section of a cloth: the fabric preset, *Weight* (from the fabric), *Stiffness*, *Thickness*, the anchors, *Pressure* (disabled: the sheet is open), *Self-collision*, *Keep area*, *Resolution* (*Now: 2,048 triangles, 10.6 mm*), which of the part is cloth, *Start* and *Drape over the part*. `tools/cloth-check.mjs`. *(re-recorded in v0.1.28: S9's second round, *Stiffness* on the stretch, shear and bending)*

<a id="c-cloth-sheet"></a><img src="ui/cloth-sheet.png" width="960" alt="Four renders by the engine of the example bottle draped by a sheet: silk falls close around it in many small folds, linen falls over it in soft folds to the floor, denim hangs in fewer, broader folds, thick leather stands out as a bell over the bottle."><br>
`cloth-sheet.png` · `87fe497` · Four fabrics of the contact sheet `out/cloth-sheet.html` over the example bottle, rendered by the engine (*Full*): silk, linen, denim and thick leather, each as its simulation left it (S9 ◆1). `tools/cloth-sheet.mjs` and `tools/cloth-check.mjs`. *(re-recorded in v0.1.28: S9's second round, the membrane with its shear, the calibrated bending and the sharp features under the cloth)*

### v0.1.22 · 2026-10-18

Drips and splashes that fall through the air, and the meter that says what is on the parts (S3d); the AI section's stored example and the preview of the job's own scene with the Full engine (X6), which re-records, without changing place, `ai-section-dark.png`, `ai-section-light.png` and `ai-section-prompt.png` (X4, X4b); organic drops (S3f); the AI model through an API (X7).

#### S3d · What remains of drops and dust on the parts (simulation)

<a id="c-physics-rain-air"></a><img src="ui/physics-rain-air.png" width="480" alt="The example bottle in Fast in the rain with a 3 m/s wind and On the parts switched on, paused at 2 s: drops as caps on the body and the cap; the physics bar says Parts: 875 drops, 0 drips, 62 in the air; the status bar, Rain on 7 parts: 875 drops, 62 in the air."><br>
`physics-rain-air.png` · `f36ca82` · The example's rain with a 3 m/s wind and *On the parts* switched on, paused at 2 simulated seconds with drops in the air (*Parts: 875 drops · 0 drips · 62 in the air*): *Fast* draws the frame's drops as caps and those in the air (the splashes that fly) as water spheres, small at this framing (S3d ◆1); the status bar says what is on the parts: *Rain on 7 parts: 875 drops, 62 in the air*. `tools/s3d-check.mjs --only air`.

#### X6 · The AI that shows and its stored preview

<a id="c-ai-x6-example-dark"></a><img src="ui/ai-x6-example-dark.png" width="440" alt="The render window's AI post-processing section with the synthetic test service: under each control its sentence and a line on what it acts on; on the right the stored example of the bottle under the Before and After divider, the line Example: reference scene, Full engine, test model; your render will differ, the values it was made at and the person's that differ, what the guard did, and the button Preview my scene (Full engine). Dark and light theme."> <a id="c-ai-x6-example-light"></a><img src="ui/ai-x6-example-light.png" width="440" alt="The render window's AI post-processing section with the synthetic test service: under each control its sentence and a line on what it acts on; on the right the stored example of the bottle under the Before and After divider, the line Example: reference scene, Full engine, test model; your render will differ, the values it was made at and the person's that differ, what the guard did, and the button Preview my scene (Full engine). Dark and light theme."><br>
`ai-x6-example-dark.png` and `ai-x6-example-light.png` · `0f52127` · The AI section as it opens: under each control's sentence, what it acts on (*Asks the model for an img2img strength of 0.3 and scales every cap of the guard* for Intervention); the **stored example** (the example bottle by the Full engine, through the guard with the test model) under the divider, *Example: reference scene, Full engine, test model; your render will differ*, *Made at Intervention 50 · Light 50 · Bounces 50 · Wear and micro-detail 25 · Natural photographic 25 — yours: Bounces 40, Wear and micro-detail 20, Style strength 30*, what the guard did and *Preview my scene (Full engine)*. Dark and light theme. `tools/ai-x6-check.mjs`.

<a id="c-ai-x6-style"></a><img src="ui/ai-x6-style.png" width="480" alt="The same section with the Warm style at strength 100: the stored example warmer on the After side of the divider, made at Warm 100."><br>
`ai-x6-style.png` · `0f52127` · *Warm* at strength 100: the style's own grade in the stored example, which changed as the list did, without calling a model (decision X6 ◆4). `tools/ai-x6-check.mjs`.

<a id="c-ai-x6-mine"></a><img src="ui/ai-x6-mine.png" width="480" alt="The section after Preview my scene: the job's own scene drawn by the Full engine under the divider, Your scene · Full engine · Synthetic test service, its size, the guard's report line and The guard let all of the AI's change through, and the measured time of the preview."><br>
`ai-x6-mine.png` · `0f52127` · After *Preview my scene (Full engine)*: the job's own scene drawn by the Full engine with the AI applied (here the synthetic service), *Your scene · Full engine · …*, its size, the guard's report line and its plain words, and the measured time. `tools/ai-x6-check.mjs`.

<a id="c-ai-x6-example-es"></a><img src="ui/ai-x6-example-es.png" width="480" alt="The AI section in Spanish: Ejemplo: escena de referencia, motor Completo, modelo de prueba; tu render será distinto, Hecho con Intervención 50…, and Vista previa de mi escena (motor Completo)."><br>
`ai-x6-example-es.png` · `0f52127` · The same section in Spanish (*Ejemplo: escena de referencia, motor Completo, modelo de prueba; tu render será distinto*). `tools/ai-x6-check.mjs`.

#### S3f · Organic drops

<a id="c-rain-organic"></a><img src="ui/rain-organic.png" width="480" alt="Six frames of a dark pane with water drops, at 0, 0.25, 0.5, 0.75, 1 and 1.25 s: a drop near the top slides down through smaller pinned drops, the path above it left clean, growing and getting longer with a rounder head as it speeds up; no line of beads behind it."><br>
`rain-organic.png` · `540471b` · The S3f parity scene (`rt_phys::example::s3f_organic_scene_at`) rendered by the native engine at 0, 0.25, 0.5, 0.75, 1 and 1.25 s, each frame aimed at the largest drop on the pane: a drop past its critical size slides down a vertical pane through smaller pinned drops, gathers those on its path (the path above it is clean), grows and runs faster, stretched along its motion with a rounder head (S3f ◆1). Re-recorded in v0.1.28 (S3g): it leaves its wet trail and no beads (S3f's last frame showed a rivulet's beads above it, ◆5). `tools/s3f-strip.mjs`.

#### X7 · The AI through an API

<a id="c-settings-ai-api"></a><img src="ui/settings-ai-api.png" width="480" alt="Settings, AI post-processing, the Model by API block: Run the model set to Through an API, the generic HTTP endpoint's form with a local test URL, the template with its placeholders, Renders go to the host, the API key stored and shown masked with the browser's warning, the passes off, the time limit, the tries and the allowed hosts."><br>
`settings-ai-api.png` · `653b05a` · *Settings ▸ AI post-processing ▸ Model by API* with *Run the model ▸ Through an API* and the generic HTTP image-to-image endpoint pointed at a local test service: the form (URL, method, key header, template with its placeholders, where the image is in the answer, the sizes), *Renders go to 127.0.0.1:…*, the key stored and shown masked (*••••7f3a*) with the web's warning about local storage, *Send the depth and edges too* off, the time limit, the tries and *Allowed hosts*. `tools/ai-api-check.mjs`.

<a id="c-settings-ai-api-preset"></a><img src="ui/settings-ai-api-preset.png" width="480" alt="The same block with the Stability AI preset: the endpoint's summary, the note that it was written from the public API documentation and not tried against the live service, and no key stored yet."><br>
`settings-ai-api-preset.png` · `653b05a` · The same block with the *Stability AI · Stable Diffusion 3.5* preset: the endpoint's summary in monospace, the note that it was written from the service's public API documentation and not tried against the live service, and no key stored yet for *api.stability.ai*. `tools/ai-api-check.mjs`.

<a id="c-ai-api-consent"></a><img src="ui/ai-api-consent.png" width="480" alt="The render window's AI post-processing section through an API: the switch off, the line Through an API, Generic HTTP image-to-image and the host, and under it the question asked in place before anything is sent, Send renders to the host?, with Allow and send and Not now."><br>
`ai-api-consent.png` · `653b05a` · The render window's *AI post-processing* through an API: turning the switch on for a host never allowed asks first, in place under it and not in a window (*Send renders to 127.0.0.1:…? While the AI is on, each render, in tiles of the image, leaves this computer…*), with *Allow and send* and *Not now*; nothing has been sent yet. `tools/ai-api-check.mjs`.

<a id="c-ai-api-section"></a><img src="ui/ai-api-section.png" width="480" alt="The same section after Allow and send: the switch on with the line Through an API, the six controls, the protections, and the preview made through the API with the divider and the guard's report Checked: geometry, materials, resolution, focus."><br>
`ai-api-section.png` · `653b05a` · After *Allow and send*: the preview went through the test service and the guard, with the same report line as a local model (*Checked: geometry ✓ · materials ✓ · resolution ✓ · focus ✓*). `tools/ai-api-check.mjs`.

### v0.1.21 · 2026-10-18

The *Shape* among the visible controls of *Ambient*, the front glass in *Fast* and the rain the scene leaves on the glass (S3b), which re-record, without changing place, `ambient-drops.png` and `ambient-mix.png` (S3); rain on the parts (S3c).

#### S3b · Rain and dust that settle, run down and fall on the lens (simulation)

<a id="c-ambient-shape"></a><img src="ui/ambient-shape.png" width="480" alt="The bottle in Fast with Water drops in a mix of shapes; in the inspector, the effect's controls with the Shape, Mix, right after the Size, its four weights and the share each gives below, and Advanced folded."><br>
`ambient-shape.png` · `fe3f101` · The bottle in *Fast* with *Water drops* in a mix of shapes; in the inspector, the effect's controls with the **Shape** (*Mix*) right after the *Size*, its four weights and the share each gives below, and *Advanced* folded (decision S3 ◆5). `tools/s3b-check.mjs --only shape`.

<a id="c-lens-glass-fast"></a><img src="ui/lens-glass-fast.png" width="480" alt="The bottle in Fast through the front glass with 8 mm drops at 150 mm from the lens at f/16: the image veiled and defocused by soft discs; in the inspector, the glass with Drops and dust By hand and its controls; the status bar says the glass is an approximation of the engine's 389 drops and 28,747 motes."><br>
`lens-glass-fast.png` · `fe3f101` · The same glass as `lens-glass.png` (8 mm drops at 150 mm, f/16) in *Fast*: the approximation with the drops and motes the engine places, soft discs with a dark edge defocused by each pixel's footprint on the glass and the dust as a tint; in the inspector, *Drops and dust ▸ By hand* and its controls; the status bar: *Front glass: approximation of the engine’s 389 drops and 28,747 motes* (decision S3 ◆9). `tools/s3b-check.mjs --only fast`.

<a id="c-physics-rain"></a><img src="ui/physics-rain.png" width="480" alt="The bottle in the rain, at 35 mm f/11, with the physics bar paused at 4 s: Glass 148 drops; in the inspector, the front glass From the scene, fed by the rain, and what is recorded at the playhead."><br>
`physics-rain.png` · `fe3f101` · Rain pushed towards the camera by a 6 m/s wind, at 35 mm f/11, with the front glass on *Drops and dust ▸ From the scene*: the physics bar paused at 4 simulated seconds (*Glass: 148 drops · 0 motes*), the inspector says the rain feeds it and what is recorded at the playhead, and *Fast* draws the glass's drops, which have slid downward. `tools/s3b-check.mjs --only rain`.

#### S3c · Drops and dust on the parts (simulation)

<a id="c-physics-rain-set"></a><img src="ui/physics-rain-set.png" width="480" alt="The example bottle in Fast in the rain with a 3 m/s wind and the On the parts switch on: the body, the cap and the set speckled with small drops; the physics bar paused at 3 s with Parts: 1,443 drops and 0 drips; the status bar says Rain on the parts: 1,443 drops on 7 parts."><br>
`physics-rain-set.png` · `324bb1e` · The example's rain with a 3 m/s wind and *On the parts* switched on in its controls: the physics bar paused at 3 simulated seconds (*Parts: 1,443 drops · 0 drips*), and *Fast* draws the recorded frame: the engine's drops as caps on the body, the neck, the cap and the set, and the film of water where it has rained; the status bar: *Rain on the parts: 1,443 drops on 7 parts*. `tools/s3c-check.mjs --only rain`.

### v0.1.20 · 2026-10-18

The wood of the *Wood* family in *Fast* through the *Wood* node's path (M3d), with its knots where *Full* puts them, and the family's fabric woven in *Fast* when its threads can be read (M3e); the drop shape and the mix of shapes in *Ambient*, and the camera's front glass (S3).

#### M3d · The family's wood in *Fast* through the path of the *Wood* node

<a id="c-m3d-wood-fast"></a><img src="ui/m3d-wood-fast.png" width="480" alt="Six wooden balls in two rows, oak on top and knotty pine below: on the left the Fast view before M3d, a flat colour with the pine's knots; in the middle the Fast view now, with the rings baked like the Wood node and the pine's knots at top left, bottom right and bottom; on the right Full mode, with the engine's rings and knots."><br>
`m3d-wood-fast.png` · `305db3e` · The family's wood on a 100 mm ball, oak (top) and knotty pine (bottom): on the left, *Fast* before M3d (its average colour and the knots of E6's layer); in the middle, *Fast* now, baked through the graph of *Simple → Nodes* like the *Wood* node (the same pixels as the wood switched to nodes), with its rings; on the right, *Full* (the `rt.wasm`). The background of the three columns is the same grey. `tests/wood-fast-browser.test.ts` with `REPACK_WRITE_CAPTURES=1`. *(re-recorded in v0.1.20: M3e, the pine's knots in *Fast*, now on top of the bake, fall where *Full* puts them; in M3d they were those of the bake, in another place)*

#### M3e · *Fast* knots where *Full* puts them and fabric baked when its threads are readable

<a id="c-m3e-fabric-fast"></a><img src="ui/m3e-fabric-fast.png" width="480" alt="Nine fabric balls in three rows, knit on top, canvas in the middle and cotton below: on the left the Fast view before M3e, a flat colour; in the middle the Fast view now, with the knit's stitches and the canvas's weft baked and the cotton flat as before; on the right Full mode, with its weave."><br>
`m3e-fabric-fast.png` · `8a5591a` · The family's fabric on a 100 mm ball, knit (top, 12.8 texels per thread), canvas (middle, 3.7) and cotton (bottom, 1.3): on the left, *Fast* before M3e (the average colour of its weave and its fuzz); in the middle, *Fast* now, the knit and the canvas baked by the *Fabric* node with the fuzz on top, the cotton, below 2.5 texels per thread, the same as before; on the right, *Full* (the `rt.wasm`). *Fast* comes out lighter than *Full* in the three columns, like any material under the white world. `tests/fabric-fast-browser.test.ts` with `REPACK_WRITE_CAPTURES=1`.

#### S3 · Rain and dust on the set and on the lens

<a id="c-ambient-drops"></a><img src="ui/ambient-drops.png" width="480" alt="The example bottle in Fast with the Water drops effect: transparent drops with their round body and the tip upward falling around the product; in the inspector, Ambient ▸ Advanced with the Drop shape chosen, its length, its tip and the shape variation."><br>
`ambient-drops.png` · `ee18304` · The example bottle in *Fast* with the *Water drops* effect: transparent drops with their round body and the tip upward falling around the product; in the inspector, *Ambient ▸ Advanced* with the *Drop* shape chosen, its *Drop length*, its *Tip* and the *Shape variation*. `tools/s3-check.mjs --only drops`. *(re-recorded in v0.1.21: S3b, the *Shape* is now among the visible controls, above *Advanced*)*

<a id="c-ambient-mix"></a><img src="ui/ambient-mix.png" width="480" alt="The same effect with the Mix shape: points, flakes, streaks and drops mixed in the viewport; in the inspector, a weight per shape and the line with the share each gives."><br>
`ambient-mix.png` · `ee18304` · The same effect with the *Mix* shape: points, flakes, streaks and drops in the viewport, each particle with the shape the engine gives it; in the inspector, a weight per shape (*Points*, *Flakes*, *Streaks*, *Drops*) and the line with the share each gives. `tools/s3-check.mjs --only mix`. *(re-recorded in v0.1.21: S3b, the *Shape* and the weights, among the visible controls)*

<a id="c-lens-glass"></a><img src="ui/lens-glass.png" width="480" alt="The bottle in Full through a wet glass at 150 mm from the lens, at f/16: soft discs with the scene upside down inside, each one a drop of the glass; in the inspector, Camera ▸ Lens ▸ Filters ▸ Front glass with its drops, its size, the dust, the seed and the distance."><br>
`lens-glass.png` · `ee18304` · The bottle in *Full* through a wet glass at 150 mm from the lens, at f/16 and with 8 mm drops: soft discs with the scene upside down inside, each one a defocused drop of the glass; in the inspector, *Camera ▸ Lens ▸ Filters ▸ Front glass* with *Drops*, *Drop size*, *Dust*, *Seed* and *Distance*. `tools/s3-check.mjs --only glass`.

### v0.1.19 · 2026-10-17

A batch's studio that travels with the project (N2b), the focal-length switch, *Keep the size of what is in focus* (C2), the traced lens's element editor (O2c) and the *Wood* and *Fabric* nodes of the material editor (M3c), which re-record, without changing place, `m3b-wood.png` and `m3b-graphs.png` (M3b).

#### N2b · The studio travels with the project

<a id="c-batch-queue-adopt"></a><img src="ui/batch-queue-adopt.png" width="480" alt="A project with a batch over two studios, opened in another browser profile with an empty library: the queue drawer with the two finished jobs, each in its studio, and above a line per studio, “The studio “Studio 1” came with the project; it is not in your library”, with the Add to my library button."><br>
`batch-queue-adopt.png` · `e5e3c11` · A project with a batch over two studios, opened in another browser profile with an empty library: the queue drawer with the two finished jobs, each rendered in the copy of its studio that the project carries, and above a line per studio, *The studio “Studio 1” came with the project; it is not in your library*, with **Add to my library**. `tools/batch-check.mjs` (g).

#### C2 · Focal-length switch

<a id="c-c2-focal-switch"></a><img src="ui/c2-focal-switch.png" width="339" alt="The inspector's Camera block with the new switch below the focal length (85 mm): Keep the size of what is in focus, on, and its helper line: on, when the focal length changes the camera moves closer or farther along its axis so that what is in focus keeps its size and the perspective changes; off, the camera stays and the framing changes."><br>
`c2-focal-switch.png` · `bbf3c6b` · The inspector's *Camera* block with the new switch below the focal length (85 mm): *Keep the size of what is in focus*, on, and its helper line, which says what it does when on (the camera moves closer or farther along its axis so that what is in focus keeps its size; the perspective changes) and what it does when off (the camera stays and the framing changes). `tools/focal-check.mjs --shots docs/ui`.

#### O2c · Lens element editor

<a id="c-o2c-lens-editor"></a><img src="ui/o2c-lens-editor.png" width="480" alt="The lens editor open on the catalogue's double Gauss, floating over the application: the engine's cross-section with the six elements numbered and the first one chosen, the tools (Add in front, Add behind, Turn 180°, Delete, Smaller, Larger, Automatic aperture), the table with the radii, thickness, glass, diameter and air of each element and of the diaphragm, and on the right what the engine computes: the design and the camera's focal length, the flange distance, the aperture, the image circle and the curves."><br>
`o2c-lens-editor.png` · `5187dd7` · The lens editor open on the catalogue's double Gauss, floating over the application: the engine's cross-section with the six elements numbered and the first one chosen, the tools (*Add in front*, *Add behind*, *Turn 180°*, *Delete*, *Smaller*, *Larger*, *Automatic aperture*), the table with the radii, thickness, glass, diameter and air of each element and of the diaphragm, and on the right what the engine computes: the design and the camera's focal length, the flange distance, the aperture, the image circle and the curves. `tools/lens-editor-check.mjs --shots docs/ui`.

<a id="c-o2c-lens-modified"></a><img src="ui/o2c-lens-modified.png" width="480" alt="The same lens modified: a new element behind the first (seven elements) and the front one turned 180° (its radii swapped and negated), checked by the engine and ready to apply: the design focal length shorter, another flange distance and another distortion, and the cross-section up to date."><br>
`o2c-lens-modified.png` · `5187dd7` · The same lens modified: a new element behind the first (seven elements) and the front one turned 180° (its radii swapped and negated), checked by the engine and ready to apply: the design focal length shorter, another flange distance and another distortion, and the cross-section up to date. `tools/lens-editor-check.mjs --shots docs/ui`.

#### M3c · Wood and Fabric nodes

<a id="c-material-nodes-wood"></a><img src="ui/material-nodes-wood.png" width="480" alt="The material editor with the Oak (Wood node) example: the Wood node, with its sphere of rings, connected to the material output's base colour, roughness, anisotropy and normal; in the panel, the material's sphere, what Fast does (a cut through the front of the part) and the Wood node's parameters."><br>
`material-nodes-wood.png` · `f21ae73` · The material editor with the *Oak (Wood node)* example: the *Wood* node, with its sphere of rings, connected to the material output's base colour, roughness, anisotropy and normal; in the panel, the material's sphere, what *Fast* does (a cut through the front of the part) and the *Wood* node's parameters. `tools/material-nodes-check.mjs --only wood`.

### v0.1.18 · 2026-10-17

The simple and the traced lens, each with its own options: tilt with a dial, the plane of focus in the viewport and through two points, and the tilted traced lens. Re-recorded here, without changing place, those of the lens (`lens-editor.png`, `lens-section.png`, `camera-bokeh.png` and `camera-optics.png`). And F1's focus: the inspector's *Focus* block, the point marker in the viewport and renders before and after click-to-focus. C1 (judgement calls applied) re-records, without changing place: `scene-type-interior.png` (K1), `m3b-graphs.png` (M3b), `ai-section-light.png` and `ai-results-light.png` (X4).

#### F1 · Focus by point and by object

<a id="c-f1-focus-inspector"></a><img src="ui/f1-focus-inspector.png" width="340" alt="The inspector's Camera block after click-to-focus: Focus on Point (Distance · Point · Object), the focus distance as a slider with its field and arrows beside it, with the distance that comes from the point (660 mm; moving it switches to Distance), and the Point row with the click-to-focus button and “On Body”."><br>
`f1-focus-inspector.png` · `1cb9f87` · The inspector's Camera block after click-to-focus: *Focus* on *Point* (*Distance · Point · Object*), the focus distance as a slider with its field and arrows beside it, with the distance that comes from the point (660 mm; moving it switches to *Distance*), and the *Point* row with the click-to-focus button and the part in focus. `tools/focus-click-check.mjs --shots docs/ui`.

<a id="c-f1-focus-marker"></a><img src="ui/f1-focus-marker.png" width="480" alt="The viewport in Fast around the point focused on the example bottle's label, with the camera selected: the point marker (a ring with four strokes and a dot in the centre) where the click landed."><br>
`f1-focus-marker.png` · `1cb9f87` · The viewport in *Fast* around the point focused on the example bottle's label, with the camera selected: the point marker (a ring with four strokes and a dot in the centre) where the click landed. `tools/focus-click-check.mjs --shots docs/ui`.

<a id="c-f1-focus-sheet"></a><img src="ui/f1-focus-sheet.png" width="480" alt="Three clicks, before F1 on the left and after on the right, in 480 × 270 final renders of a 1.3 mm checkerboard tilted 45° seen with 135 mm at f/1.4 from 600 mm; a ring marks the click's pixel. Top and middle, the lens with 6° of tilt and the click in the corners: before, the sharp band passed about 35 pixels from the ring, after, it passes through it. Bottom, the traced double Gauss wide open and the click in the centre: before, the band was to the upper left of the ring, after, it crosses it."><br>
`f1-focus-sheet.png` · `ed0e937` · Three clicks, before F1 on the left and after on the right (*before*: `319614b`), in 480 × 270 final renders of a 1.3 mm checkerboard tilted 45° seen with 135 mm at f/1.4 from 600 mm; a ring marks the click's pixel. Top and middle, the lens with 6° of tilt and the click in the corners: before, the sharp band passed about 35 pixels from the ring, after, it passes through it. Bottom, the traced double Gauss wide open and the click in the centre: before, the band was to the upper left of the ring, after, it crosses it. Made with `tools/focus-sheet.mjs` from the renders of `tests/focus-measure.test.ts` (`REPACK_FOCUS_MEASURE=1`, with `rt`).

#### O4 · Simple and traced lens: options for each

<a id="c-o4-simple-optics"></a><img src="ui/o4-simple-optics.png" width="331" alt="The simple lens's advanced optics with the new Tilt and shift block: the tilt at 7.2°, the “Plane runs to” dial pointing up (like the floor) with its four shortcuts and the angle, Through two points…, Square, Show the plane and the H and V shift."><br>
`o4-simple-optics.png` · `f4f5e12` · The simple lens's advanced optics with the new Tilt and shift block: the tilt at 7.2°, the “Plane runs to” dial pointing up (like the floor) with its four shortcuts and the angle, Through two points…, Square, Show the plane and the H and V shift.

<a id="c-o4-tilt-overlay"></a><img src="ui/o4-tilt-overlay.png" width="480" alt="The viewport in Fast mode with the plane of focus drawn: a translucent trapezoid with its grid, in greys, laid towards the floor behind the bottle, and the focus point at its centre."><br>
`o4-tilt-overlay.png` · `f4f5e12` · The viewport in Fast mode with the plane of focus drawn: a translucent trapezoid with its grid, in greys, laid towards the floor behind the bottle, and the focus point at its centre.

<a id="c-o4-traced-more"></a><img src="ui/o4-traced-more.png" width="331" alt="More options of the traced lens: its own tilt (6°, the plane upward), the note that the lens turns until it gives the simple lens's plane, the shift, the rest of the diaphragm (roundness, rotation, obstruction) and the non-physical settings."><br>
`o4-traced-more.png` · `f4f5e12` · More options of the traced lens: its own tilt (6°, the plane upward), the note that the lens turns until it gives the simple lens's plane, the shift, the rest of the diaphragm (roundness, rotation, obstruction) and the non-physical settings.

<a id="c-o4-traced-tilt"></a><img src="ui/o4-traced-tilt.png" width="480" alt="The rt --tilt-sheet sheet: small lights over a receding floor, a 50 mm at f/2 at 40 cm from the floor focused at 1.2 m. On the left the straight lens (only the 1.2 m row sharp; the near and far ones, discs); on the right tilted 6.8° to lay the plane on the floor (all sharp). Top the simple lens, bottom the traced double Gauss, with its own character in the corners."><br>
`o4-traced-tilt.png` · `f4f5e12` · The `rt --tilt-sheet` sheet: small lights over a receding floor, a 50 mm at f/2 at 40 cm from the floor focused at 1.2 m. On the left the straight lens (only the 1.2 m row sharp; the near and far ones, discs); on the right tilted 6.8° to lay the plane on the floor (all sharp). Top the simple lens, bottom the traced double Gauss, with its own character in the corners.

### v0.1.17 · 2026-10-17

The light catalogue in Sets and Lights, with its filters, the question about the lights that are there and the thumbnail size; step arrows on every value and sliders where they fit; the interior camera: straight verticals, the plan with the ceiling hidden from camera and the 2:1 panorama. Re-recorded here, without changing place: the four of U5's render window and queue (`render-window-image.png`, `render-window-animation.png`, `queue-drawer.png` and `results-split.png`), with today's interface, and `sets-catalogue.png` (L6) and `scene-type-interior.png` (K1), with L7's *Light* section. N2: the render window with a cameras × studios batch and the queue with it finished.

#### L7 · Sets and Lights: reorganised catalogue

<a id="c-light-sets"></a><img src="ui/light-sets.png" width="480" alt="The Light section in the Sets group: the Product type and Subject filters, with Bottle chosen; 7 of 17 sets, all with thumbnails of the same size, and the product type's rig in force first, dimmed and marked outside the filters."><br>
`light-sets.png` · `71fa0a1` · The *Light* section in the *Sets* group: the *Product type* and *Subject* filters, with *Bottle* chosen; *7 of 17 sets*, all the thumbnails the same size, and the product type's rig in force first, dimmed and marked *Outside the filters*.

<a id="c-light-lights"></a><img src="ui/light-lights.png" width="480" alt="The Lights group with the Style filter on Cinematic: 11 of 78 setups, with thumbnails the size of the sets'."><br>
`light-lights.png` · `71fa0a1` · The *Lights* group with the *Style* filter on *Cinematic*: *11 of 78 setups*, with thumbnails the size of the sets'.

<a id="c-light-question"></a><img src="ui/light-question.png" width="480" alt="In Spanish: when choosing Low key with lights in the scene, the inline question “There are lights in the scene. What happens to them when Low key comes in?” with Replace, Hide, Add, Cancel and Remember my choice."><br>
`light-question.png` · `71fa0a1` · In Spanish: when choosing *Low key* with lights in the scene, the inline question “There are lights in the scene. What happens to them when Low key comes in?” with *Replace*, *Hide*, *Add*, *Cancel* and *Remember my choice*.

<a id="c-light-thumb-sizes"></a><img src="ui/light-thumb-sizes.png" width="480" alt="The small thumbnails (four columns, image only) and large ones (two columns), chosen with the button to the right of the Light header; after Hide on a set, In the set keeps its background and floor."><br>
`light-thumb-sizes.png` · `71fa0a1` · The small thumbnails (four columns, image only) and large ones (two columns), chosen with the button to the right of the *Light* header; after *Hide* on a set, *In the set* keeps its background and floor.

#### U15 · Arrows and sliders on values

<a id="c-u15-light-fields"></a><img src="ui/u15-light-fields.png" width="480" alt="An own light (Area) chosen: in the inspector, Width, Distance, Temperature and Power are fields with their ▲ ▼ arrows on the right; Azimuth, Elevation and Spread, sliders with their field and arrows beside them (Spread at 180°, its maximum, with ▲ switched off); the X, Y, Z Coordinates carry the compact pair."><br>
`u15-light-fields.png` · `84f0673` · An own light (Area) chosen: in the inspector, Width, Distance, Temperature and Power are fields with their ▲ ▼ arrows on the right; Azimuth, Elevation and Spread, sliders with their field and arrows beside them (Spread at 180°, its maximum, with ▲ switched off); the X, Y, Z Coordinates carry the compact pair.

<a id="c-u15-part-triplets"></a><img src="ui/u15-part-triplets.png" width="339" alt="The inspector column with the Part section: Position, Rotation and Scale in 102 px X, Y, Z triplets with the compact pair of arrows, the pointer over the ▲ of Position's X; below, the Edge bevel with the normal pair."><br>
`u15-part-triplets.png` · `84f0673` · The inspector column with the Part section: Position, Rotation and Scale in 102 px X, Y, Z triplets with the compact pair of arrows, the pointer over the ▲ of Position's X; below, the Edge bevel with the normal pair.

<a id="c-u15-settings-sliders"></a><img src="ui/u15-settings-sliders.png" width="480" alt="Settings ▸ Preferences with Orbit speed, Zoom speed and Gizmo size turned into sliders with their field and arrows (100 %)."><br>
`u15-settings-sliders.png` · `84f0673` · Settings ▸ Preferences with Orbit speed, Zoom speed and Gizmo size turned into sliders with their field and arrows (100 %).

#### N2 · Queue, passes and batches

<a id="c-batch-window"></a><img src="ui/batch-window.png" width="480" alt="The Render window, Image tab, with a batch prepared: the name {project}_{camera}_{studio} with its chips, the Alpha, Depth and Part ID passes chosen in 32-bit EXR, All cameras (2) and All studios (2) with the notice “Batch of 4 images: cameras 2 × studios 2”, and the ZIP switch on."><br>
`batch-window.png` · `8816f19` · The Render window, Image tab, with a batch prepared: the name {project}_{camera}_{studio} with its chips, the Alpha, Depth and Part ID passes chosen in 32-bit EXR, All cameras (2) and All studios (2) with the notice “Batch of 4 images: cameras 2 × studios 2”, and the ZIP switch on.

<a id="c-batch-queue"></a><img src="ui/batch-queue.png" width="480" alt="The queue drawer with the 2 × 2 batch finished: four jobs (each camera in each studio, in that order) with its studio next to the camera and “+3 passes · ZIP” at the end of the name, and the history with the four images."><br>
`batch-queue.png` · `8816f19` · The queue drawer with the 2 × 2 batch finished: four jobs (each camera in each studio, in that order) with its studio next to the camera and “+3 passes · ZIP” at the end of the name, and the history with the four images.

#### K3 · Interiors camera

<a id="c-k3-verticals"></a><img src="ui/k3-verticals.png" width="480" alt="The test room in Full with the camera at 1.5 m looking 10° down and straight verticals on: the corner of the walls comes out vertical. In the Camera section, the projection, the Straight verticals switch with its note (shift of −4.2 mm for 10° of tilt), the eye height with Standing and Seated and the 24, 28 and 35 mm interior lenses; the automatic exposure measured in the status bar."><br>
`k3-verticals.png` · `0082860` · The test room in Full with the camera at 1.5 m looking 10° down and straight verticals on: the corner of the walls comes out vertical. In the Camera section, the projection, the Straight verticals switch with its note (shift of −4.2 mm for 10° of tilt), the eye height with Standing and Seated and the 24, 28 and 35 mm interior lenses; the automatic exposure measured in the status bar.

<a id="c-k3-plan-fast"></a><img src="ui/k3-plan-fast.png" width="480" alt="The Plan view (orthographic from above) in Fast with the ceiling chosen and Visible to camera off in the Part section: the floor, the sofa, the table and the ball are seen below the ceiling."><br>
`k3-plan-fast.png` · `0082860` · The Plan view (orthographic from above) in Fast with the ceiling chosen and Visible to camera off in the Part section: the floor, the sofa, the table and the ball are seen below the ceiling.

<a id="c-k3-plan"></a><img src="ui/k3-plan.png" width="480" alt="The same plan in Full: the ceiling is not seen and the room is still lit by the window with the ceiling giving its shadow and its bounces; the automatic exposure measured in the status bar."><br>
`k3-plan.png` · `0082860` · The same plan in Full: the ceiling is not seen and the room is still lit by the window with the ceiling giving its shadow and its bounces; the automatic exposure measured in the status bar.

<a id="c-k3-panorama"></a><img src="ui/k3-panorama.png" width="480" alt="The Panorama 360° (2:1) projection in Full from inside the test room: the four walls, the floor and the ceiling in a single equirectangular image, with the window to one side."><br>
`k3-panorama.png` · `0082860` · The Panorama 360° (2:1) projection in Full from inside the test room: the four walls, the floor and the ceiling in a single equirectangular image, with the window to one side.

<a id="c-k3-verticals-fast"></a><img src="ui/k3-verticals-fast.png" width="480" alt="The test room in Fast with Straight verticals on: the camera at 1.5 m looking 10° down and the vertical edges parallel; the inspector states the −4.2 mm shift that corrects it"><br>
`k3-verticals-fast.png` · `0082860` · The same correction in Fast: with *Straight verticals* the vertical edges come out parallel, and the inspector states the shift it applies (−4.2 mm for 10° of tilt), with the eye-height presets and the interior focal lengths.

<a id="c-k3-panorama-fast"></a><img src="ui/k3-panorama-fast.png" width="480" alt="The 360° panorama (2:1) in Fast, drawn from the six faces of a cube: the whole room around the camera"><br>
`k3-panorama-fast.png` · `0082860` · The 360° panorama in Fast, drawn from the six faces of a cube with the same map as the engine; nothing is drawn on top of it (outline, gizmo).

### v0.1.16 · 2026-10-17

Animation and video: the three-step wizard with the grid of types, the custom curve, fades between shots and the encoded video in the render window.

#### N1 · Animation and video in the KeyShot style

<a id="c-animation-n1-wizard"></a><img src="ui/animation-n1-wizard.png" width="480" alt="The timeline with three tracks (the camera with three shots and a fade to black at the second one's cut, the model that spins and the Gloss ABS material that changes colour with a custom curve) and the “+ Animate…” wizard at step 1 of 3, with “A part or a group” and the lid chosen. The animations also appear under their target in the scene tree."><br>
`animation-n1-wizard.png` · `b2eeab6` · The timeline with three tracks (the camera with three shots and a fade to black at the second one's cut, the model that spins and the Gloss ABS material that changes colour with a custom curve) and the “+ Animate…” wizard at step 1 of 3, with “A part or a group” and the lid chosen. The animations also appear under their target in the scene tree.

<a id="c-animation-n1-cards"></a><img src="ui/animation-n1-cards.png" width="480" alt="Step 2 of the wizard for a material: the grid of cards of the Materials group (Material colour and Fade, each with its sentence), with Back and Next."><br>
`animation-n1-cards.png` · `b2eeab6` · Step 2 of the wizard for a material: the grid of cards of the Materials group (Material colour and Fade, each with its sentence), with Back and Next.

<a id="c-animation-n1-curve"></a><img src="ui/animation-n1-curve.png" width="480" alt="The properties of “Gloss ABS · Material colour · 0–3 s” with the Custom curve: the editor with its two handles, the first one dragged (x1 0.62, y1 0.4) and its fields below; in the viewport, the parts of that material marked."><br>
`animation-n1-curve.png` · `b2eeab6` · The properties of “Gloss ABS · Material colour · 0–3 s” with the Custom curve: the editor with its two handles, the first one dragged (x1 0.62, y1 0.4) and its fields below; in the viewport, the parts of that material marked.

<a id="c-render-window-video"></a><img src="ui/render-window-video.png" width="480" alt="The Render window in Animation with Video output: WebM VP9 chosen and MP4 H.264 disabled (this Chromium does not encode it), the line “One file: Untitled_Camera 1_0001.webm, WebM VP9, 48 frames at 24 fps” and the summary with WEBM VP9. It is what render-window-animation.png (U5) still showed as “coming soon”."><br>
`render-window-video.png` · `b2eeab6` · The Render window in Animation with Video output: WebM VP9 chosen and MP4 H.264 disabled (this Chromium does not encode it), the line “One file: Untitled_Camera 1_0001.webm, WebM VP9, 48 frames at 24 fps” and the summary with WEBM VP9. It is what render-window-animation.png (U5) still showed as “coming soon”.

### v0.1.15 · 2026-10-17

Scene type (Product, Interior, Catalogue), the Interior light style with seven recipes, the Interior Doctor and the Engine Doctor.

#### K1 · Scene type, interior lighting and interiors Doctor

<a id="c-scene-type-interior"></a><img src="ui/scene-type-interior.png" width="480" alt="The Interior scene type chosen (Product · Interior · Catalogue) and the Interior light style with its seven recipes: morning, midday and afternoon window, overcast, night lamps, blue hour and white studio room. The part looks small because Interior sets 28 mm."><br>
`scene-type-interior.png` · `431e7b8` · The Interior scene type chosen (Product · Interior · Catalogue) and the Interior light style with its seven recipes: morning, midday and afternoon window, overcast, night lamps, blue hour and white studio room. The part looks small because Interior sets 28 mm. *(re-recorded in v0.1.17: Interior is a style of L7's Lights group)* *(re-recorded in v0.1.18: C1, *Interior* starts with the *Midday window* recipe; the product type's set decoration stays)*

#### D1 · Engine Doctor

<a id="c-doctor-engine"></a><img src="ui/doctor-engine.png" width="480" alt="The Doctor with the engine and scene checks in the popover: Engine, SIMD (with the Settings button), Light tree, Denoise (with Fix), Tone, scale, origin and smoothing, and Fix all."><br>
`doctor-engine.png` · `e17f146` · The Doctor with the engine and scene checks in the popover: Engine, SIMD (with the Settings button), Light tree, Denoise (with Fix), Tone, scale, origin and smoothing, and Fix all.

### v0.1.14 · 2026-10-17

Section view (a plane that cuts the part and caps the cut) and IES lights.

#### L5 · IES lights

<a id="c-ies-light"></a><img src="ui/ies-light.png" width="480" alt="An IES light in the inspector: profile name, polar plot drawn from the file (C0–C180 and C90–C270 planes), peak, beam angle and the notice that Fast approximates it with a spot."><br>
`ies-light.png` · `6d90dc9` · An IES light in the inspector: profile name, polar plot drawn from the file (C0–C180 and C90–C270 planes), peak, beam angle and the notice that Fast approximates it with a spot.

<a id="c-ies-light-full"></a><img src="ui/ies-light-full.png" width="480" alt="The IES light in Full mode: the engine uses the file's whole profile."><br>
`ies-light-full.png` · `6d90dc9` · The IES light in Full mode: the engine uses the file's whole profile.

#### Q1 · Section view

<a id="c-section-fast"></a><img src="ui/section-fast.png" width="480" alt="The section view in Fast mode: a cutting plane removes one side of the bottle and caps the cut with the material's colour; the inspector warns of the two open parts without a cap."><br>
`section-fast.png` · `3c51cd8` · The section view in Fast mode: a cutting plane removes one side of the bottle and caps the cut with the material's colour; the inspector warns of the two open parts without a cap.

<a id="c-section-full"></a><img src="ui/section-full.png" width="480" alt="The same section view in Full mode: the tracer cuts and caps the solid, also in shadows and reflections."><br>
`section-full.png` · `3c51cd8` · The same section view in Full mode: the tracer cuts and caps the solid, also in shadows and reflections.

### v0.1.13 · 2026-10-16

Adaptive sampling and “Finish by noise” in the render window.

#### E10 · Adaptive sampling and finish by noise

<a id="c-render-window-noise"></a><img src="ui/render-window-noise.png" width="480" alt="Render ▸ Quality with “Finish by: Noise” at 1 %: the samples are the cap and the estimate comes from the viewport's passes."><br>
`render-window-noise.png` · `b4718c4` · Render ▸ Quality with “Finish by: Noise” at 1 %: the samples are the cap and the estimate comes from the viewport's passes.

<a id="c-meter-adaptive"></a><img src="ui/meter-adaptive.png" width="277" alt="The viewport meter in Full saying “Adaptive · 16–17 samples” next to “Denoised”."><br>
`meter-adaptive.png` · `b4718c4` · The viewport meter in Full saying “Adaptive · 16–17 samples” next to “Denoised”.

### v0.1.12 · 2026-10-16

Node materials work in Full and in renders.

#### M3b · The engine evaluates graphs

<a id="c-m3b-graphs"></a><img src="ui/m3b-graphs.png" width="480" alt="The ten examples of the node editor in Full mode: with the mean of each output (left) and with the graph program that the engine runs (right)."><br>
`m3b-graphs.png` · `fbb054e` · The ten examples of the node editor in Full mode: with the mean of each output (left) and with the graph program that the engine runs (right). *(re-recorded in v0.1.18: C1, the metallic paint's flakes face outward; and in v0.1.19: M3c, the wood example is the oak with the Wood node; `tests/m3b-graphs-sheet.test.ts` makes it)*

<a id="c-m3b-wood"></a><img src="ui/m3b-wood.png" width="480" alt="Two oak boxes in the engine: the catalogue's Wood family on the left and the nodes example with the Wood node on the right, the same wood (fine, straight rings, pores)."><br>
`m3b-wood.png` · `fbb054e` · Two oak boxes in the engine: the catalogue's *Wood* family on the left and the nodes example with the *Wood* node on the right, the same wood (fine, straight rings, pores). *(re-recorded in v0.1.19: M3c; in M3b the example, “Wood with two noises”, did not yet resemble the family; `tests/m3c-wood-sheet.test.ts` makes it)*

### v0.1.11 · 2026-10-16

Improved ambient particles: dust against the light, rain without dots and cheaper.

No new screenshots in this version; what it brought and has no screenshot is in “No screenshot”.

### v0.1.10 · 2026-10-16

Image textures, mapping and labels in Full and in renders.

No new screenshots in this version; what it brought and has no screenshot is in “No screenshot”.

### v0.1.9 · 2026-10-16

Live view of the selected render in the queue.

#### U14 · Live view in the queue

<a id="c-queue-live"></a><img src="ui/queue-live.png" width="440" alt="The queue's live view: the click on the job being rendered opens its image while the engine adds samples, with the LIVE chip, the samples and the progress. Light and dark theme."> <a id="c-queue-live-dark"></a><img src="ui/queue-live-dark.png" width="440" alt="The queue's live view: the click on the job being rendered opens its image while the engine adds samples, with the LIVE chip, the samples and the progress. Light and dark theme."><br>
`queue-live.png` and `queue-live-dark.png` · `ab06ce9` · The queue's live view: the click on the job being rendered opens its image while the engine adds samples, with the LIVE chip, the samples and the progress. Light and dark theme.

### v0.1.8 · 2026-10-16

The window with a lens's elements when the pointer rests on it.

#### O2b · Lens window on hover

<a id="c-lens-hover"></a><img src="ui/lens-hover.png" width="440" alt="The window with a lens's elements when the pointer rests on it in the list: “Five-element symmetric”, with its cross-section, its source and the numbers the engine gives. Light and dark theme."> <a id="c-lens-hover-dark"></a><img src="ui/lens-hover-dark.png" width="440" alt="The window with a lens's elements when the pointer rests on it in the list: “Five-element symmetric”, with its cross-section, its source and the numbers the engine gives. Light and dark theme."><br>
`lens-hover.png` and `lens-hover-dark.png` · `430f1ef` · The window with a lens's elements when the pointer rests on it in the list: “Five-element symmetric”, with its cross-section, its source and the numbers the engine gives. Light and dark theme.

<a id="c-lens-hover-chip"></a><img src="ui/lens-hover-chip.png" width="480" alt="The window of the lenses of a character (Wide) when passing over its chip: two lenses side by side with their cross-sections and numbers."><br>
`lens-hover-chip.png` · `430f1ef` · The window of the lenses of a character (Wide) when passing over its chip: two lenses side by side with their cross-sections and numbers.

### v0.1.7 · 2026-10-16

Wood, fabric and edge bevel in Full, materials with more realism, traced lens with 16 lenses, effect filters on the lens, 88 setup thumbnails redone and the fixes from the bug report of 2026-10-14.

#### O3a · Lens effect filters: black, white and gold diffusion, glimmer, net, star, streaks

<a id="c-lens-filters"></a><img src="ui/lens-filters.png" width="331" alt="Camera ▸ Filters: a black diffusion and an 8-point star stacked, each with its strength, points and angle."><br>
`lens-filters.png` · `304696f` · Camera ▸ Filters: a black diffusion and an 8-point star stacked, each with its strength, points and angle.

#### O2 · Traced lens

<a id="c-lens-editor"></a><img src="ui/lens-editor.png" width="331" alt="Camera ▸ Traced lens: the character (Clinical, Soft, Swirl, Vintage…), the catalogue lens with its source, the coating, the spherical-aberration gap and the blades."><br>
`lens-editor.png` · `99df141` · Camera ▸ Traced lens: the character (Clinical, Soft, Swirl, Vintage…), the catalogue lens with its source, the coating, the spherical-aberration gap and the blades. *(re-recorded in v0.1.18: Simple lens · Traced lens, O4)*

<a id="c-lens-section"></a><img src="ui/lens-section.png" width="331" alt="What the engine computes for the lens: its cross-section, focal length, flange distance, f-number and T-stop, elements and groups, entrance pupil and the distortion and light-towards-the-corner curves."><br>
`lens-section.png` · `99df141` · What the engine computes for the lens: its cross-section, focal length, flange distance, f-number and T-stop, elements and groups, entrance pupil and the distortion and light-towards-the-corner curves. *(re-recorded in v0.1.18, O4)*

### v0.1.6 · 2026-10-14

Textures and labels, node-based material editor, studio sets, bokeh chooser, TIFF and RAW output, aspect ratio in the camera, plugins with the film one, exploded views and new timeline, rigid bodies, ambient particles, live denoise, edge smoothing and update from the app.

#### No phase · Camera list with a pencil (reported on 2026-10-14)

<a id="c-camera-menu"></a><img src="ui/camera-menu.png" width="480" alt="The viewport's camera list with each one's lens (85 mm · f/5.6) and a pencil per row; in the background, the Camera section that says which camera it edits."><br>
`camera-menu.png` · `c625777` · The viewport's camera list with each one's lens (85 mm · f/5.6) and a pencil per row; in the background, the Camera section that says which camera it edits.

<a id="c-camera-edit"></a><img src="ui/camera-edit.png" width="480" alt="The card of Camera 2 opened with the pencil: name, Activate, Look through, lens and position, without activating it."><br>
`camera-edit.png` · `c625777` · The card of Camera 2 opened with the pencil: name, Activate, Look through, lens and position, without activating it.

<a id="c-camera-section"></a><img src="ui/camera-section.png" width="340" alt="The scene inspector's Camera section titled with the camera it edits (Camera 1), with the same pencil."><br>
`camera-section.png` · `c625777` · The scene inspector's Camera section titled with the camera it edits (Camera 1), with the same pencil.

#### M2a · Textures: import, mapping, labels and preview

<a id="c-textures-fast"></a><img src="ui/textures-fast.png" width="480" alt="A test cube with the six texture slots drawn in Fast mode: colour with quadrants and an arrow, roughness and metal, normal map, alpha with a cut-out corner and a ring of emission."><br>
`textures-fast.png` · `14cf9bc` · A test cube with the six texture slots drawn in Fast mode: colour with quadrants and an arrow, roughness and metal, normal map, alpha with a cut-out corner and a ring of emission.

<a id="c-textures-inspector"></a><img src="ui/textures-inspector.png" width="339" alt="The inspector's Textures section: one slot per map with its preview, channel, invert, normal-map intensity, alpha as cutout with threshold and emission tint. Dark theme in English; the light one in Spanish also shows Mapping and Labels."> <a id="c-textures-inspector-light"></a><img src="ui/textures-inspector-light.png" width="339" alt="The inspector's Textures section: one slot per map with its preview, channel, invert, normal-map intensity, alpha as cutout with threshold and emission tint. Dark theme in English; the light one in Spanish also shows Mapping and Labels."><br>
`textures-inspector.png` and `textures-inspector-light.png` · `14cf9bc` · The inspector's Textures section: one slot per map with its preview, channel, invert, normal-map intensity, alpha as cutout with threshold and emission tint. Dark theme in English; the light one in Spanish also shows Mapping and Labels.

<a id="c-box-projection"></a><img src="ui/box-projection.png" width="480" alt="Box projection of a checker texture on a cube, with no seams between the faces."><br>
`box-projection.png` · `14cf9bc` · Box projection of a checker texture on a cube, with no seams between the faces.

<a id="c-label-placed"></a><img src="ui/label-placed.png" width="480" alt="A label placed with click and drag on the example bottle: a red stripe on paper."><br>
`label-placed.png` · `14cf9bc` · A label placed with click and drag on the example bottle: a red stripe on paper.

#### U11 · Live noise reduction

<a id="c-denoise-live"></a><img src="ui/denoise-live.png" width="480" alt="The viewport in Full mode with Denoise in the top bar: the image cleans up as it accumulates, and “Denoised” in the meter."><br>
`denoise-live.png` · `b5434b8` · The viewport in Full mode with Denoise in the top bar: the image cleans up as it accumulates, and “Denoised” in the meter.

#### P5 · Update from within the application

<a id="c-update-install"></a><img src="ui/update-install.png" width="480" alt="Settings ▸ Updates downloading the new version (45 %), with “Cancel the update”; the progress also shows in the status bar."><br>
`update-install.png` · `f93955b` · Settings ▸ Updates downloading the new version (45 %), with “Cancel the update”; the progress also shows in the status bar.

#### L6 · Studio sets with photographic judgement

<a id="c-sets-catalogue"></a><img src="ui/sets-catalogue.png" width="480" alt="The catalogue of studio sets with their thumbnails rendered by the engine, the description of “Long strip and black edge” and that set applied to the bottle (dark background, black acrylic floor and cards)."><br>
`sets-catalogue.png` · `6ce8c67` · The catalogue of studio sets with their thumbnails rendered by the engine, the description of “Long strip and black edge” and that set applied to the bottle (dark background, black acrylic floor and cards). *(re-recorded in v0.1.17: L7's Sets group, the thumbnails the same size as the others)*

#### P6 · Plugins, and the film plugin (aintfilm)

<a id="c-settings-plugins"></a><img src="ui/settings-plugins.png" width="480" alt="Settings ▸ Plugins: the registry's plugins (aintfilm · film simulation, with a closed licence) and “Install from a file” with the activation key."><br>
`settings-plugins.png` · `b150270` · Settings ▸ Plugins: the registry's plugins (aintfilm · film simulation, with a closed licence) and “Install from a file” with the activation key.

<a id="c-render-plugins-film"></a><img src="ui/render-plugins-film.png" width="300" alt="The render window ▸ Plugins with the film plugin: recipe carousel with filters, preview and apply to jobs."><br>
`render-plugins-film.png` · `b150270` · The render window ▸ Plugins with the film plugin: recipe carousel with filters, preview and apply to jobs.

#### U12 · TIFF and RAW (DNG) output

<a id="c-render-format-tiff"></a><img src="ui/render-format-tiff.png" width="480" alt="The render window with 32-bit floating-point TIFF output (linear light), next to PNG, JPEG, EXR and RAW (DNG)."><br>
`render-format-tiff.png` · `a424a31` · The render window with 32-bit floating-point TIFF output (linear light), next to PNG, JPEG, EXR and RAW (DNG).

#### O1 · Improved thin lens and bokeh selector

<a id="c-camera-bokeh"></a><img src="ui/camera-bokeh.png" width="300" alt="The bokeh chooser: twenty types with a thumbnail rendered by the engine; those that need the traced lens say “coming soon”."><br>
`camera-bokeh.png` · `0830f93` · The bokeh chooser: twenty types with a thumbnail rendered by the engine; those that need the traced lens say “coming soon”. *(re-recorded in v0.1.7, and in v0.1.18: seventeen types, without the three of the traced lens, O4)*

<a id="c-camera-optics"></a><img src="ui/camera-optics.png" width="300" alt="Advanced optics: blades, roundness, rotation, profile, obstruction, cat's eye, anamorphic, tilt and shift, and the “non-physical” controls."><br>
`camera-optics.png` · `0830f93` · Advanced optics: blades, roundness, rotation, profile, obstruction, cat's eye, anamorphic, tilt and shift, and the “non-physical” controls. *(re-recorded in v0.1.7, and in v0.1.18 with O4's tilt block)*

#### U13 · Image aspect ratio in the camera

<a id="c-camera-aspect"></a><img src="ui/camera-aspect.png" width="480" alt="The Camera section with the 4:3 aspect ratio chosen and the viewport frame changed."><br>
`camera-aspect.png` · `3ba8740` · The Camera section with the 4:3 aspect ratio chosen and the viewport frame changed.

<a id="c-render-size-from-camera"></a><img src="ui/render-size-from-camera.png" width="480" alt="The render window: the pixel height follows the camera's aspect ratio (4:3, 1920 × 1440) and says so below."><br>
`render-size-from-camera.png` · `3ba8740` · The render window: the pixel height follows the camera's aspect ratio (4:3, 1920 × 1440) and says so below.

#### S4a · Ambient: stateless air particles

<a id="c-ambient-section"></a><img src="ui/ambient-section.png" width="480" alt="The Ambient section with a snow effect (153 particles), its controls (amount, size, energy, chaos, wind, gravity) and the particles drawn in the viewport."><br>
`ambient-section.png` · `f200fe3` · The Ambient section with a snow effect (153 particles), its controls (amount, size, energy, chaos, wind, gravity) and the particles drawn in the viewport.

<a id="c-ambient-gallery"></a><img src="ui/ambient-gallery.png" width="300" alt="The Ambient effect chooser: dust motes, pollen, rain, snow, dust cloud, ash, bubbles and confetti; haze, light shafts and fog, “coming soon”."><br>
`ambient-gallery.png` · `f200fe3` · The Ambient effect chooser: dust motes, pollen, rain, snow, dust cloud, ash, bubbles and confetti; haze, light shafts and fog, “coming soon”.

#### N6 · Configurable exploded view and clear timeline

<a id="c-animation-timeline"></a><img src="ui/animation-timeline.png" width="480" alt="The three-zone timeline: tree of what is animated, ruler with the bars and properties of the chosen move (stacked exploded view along Z) with its track in the viewport."><br>
`animation-timeline.png` · `1f8f8fb` · The three-zone timeline: tree of what is animated, ruler with the bars and properties of the chosen move (stacked exploded view along Z) with its track in the viewport.

<a id="c-explode-types"></a><img src="ui/explode-types.png" width="300" alt="Exploded views of the example bottle by type (linear separate, linear stack, radial, spherical and by levels), with four frames of each."><br>
`explode-types.png` · `1f8f8fb` · Exploded views of the example bottle by type (linear separate, linear stack, radial, spherical and by levels), with four frames of each.

#### S2 · Rigid bodies: “Drop”, the physics bar and recording

<a id="c-physics-bar"></a><img src="ui/physics-bar.png" width="960" alt="The physics bar under the viewport: Start, Pause or Resume, Stop and Reset, with the simulated time and the awake bodies."><br>
`physics-bar.png` · `79a3d24` · The physics bar under the viewport: Start, Pause or Resume, Stop and Reset, with the simulated time and the awake bodies.

<a id="c-physics-drop"></a><img src="ui/physics-drop.png" width="480" alt="Drop: a cube, a sphere and a cylinder in the air (left) and at rest on the floor after the simulation (right)."><br>
`physics-drop.png` · `79a3d24` · Drop: a cube, a sphere and a cylinder in the air (left) and at rest on the floor after the simulation (right).

<a id="c-physics-drop-strip"></a><img src="ui/physics-drop-strip.png" width="960" alt="Six instants of the recorded clip of the fall, from 0 to 0.83 s."><br>
`physics-drop-strip.png` · `79a3d24` · Six instants of the recorded clip of the fall, from 0 to 0.83 s.

#### M3a · Node material editor: model, editor and preview

<a id="c-material-nodes"></a><img src="ui/material-nodes.png" width="480" alt="The node-based material editor with the marble example: nodes with their preview, connections, result sphere, Examples and Add node."><br>
`material-nodes.png` · `15a6d96` · The node-based material editor with the marble example: nodes with their preview, connections, result sphere, Examples and Add node.

<a id="c-material-nodes-preview"></a><img src="ui/material-nodes-preview.png" width="460" alt="The bottle with the node editor's marble drawn in the Fast viewport."><br>
`material-nodes-preview.png` · `15a6d96` · The bottle with the node editor's marble drawn in the Fast viewport.

#### U11b · Denoise strength

<a id="c-denoise-strength"></a><img src="ui/denoise-strength.png" width="480" alt="Render ▸ Advanced ▸ Denoise (Off, Viewport, Render or Both) with the Strength at 50 % and the caustic quality."><br>
`denoise-strength.png` · `920afb9` · Render ▸ Advanced ▸ Denoise (Off, Viewport, Render or Both) with the Strength at 50 % and the caustic quality.

#### E11 · Edge smoothing, from cheaper to costlier

<a id="c-settings-aa"></a><img src="ui/settings-aa.png" width="480" alt="Settings ▸ Render engine ▸ Edge smoothing: Fast mode's MSAA and Full mode's six pixel filters, from None to “Fine + edges ×4”."><br>
`settings-aa.png` · `920afb9` · Settings ▸ Render engine ▸ Edge smoothing: Fast mode's MSAA and Full mode's six pixel filters, from None to “Fine + edges ×4”.

<a id="c-meter-filter"></a><img src="ui/meter-filter.png" width="186" alt="The viewport meter with “Filter · Standard”: the engine says which pixel filter it uses."><br>
`meter-filter.png` · `920afb9` · The viewport meter with “Filter · Standard”: the engine says which pixel filter it uses.

### v0.1.5 · 2026-10-14

Caustics and own denoise, own lights and lights and cameras in the viewport, the AI's prompt and variants, guided tour and notices of the AI runtime.

#### X4b · Own prompt and variants

<a id="c-ai-section-prompt"></a><img src="ui/ai-section-prompt.png" width="480" alt="The AI post-processing section with an own prompt (“Late afternoon light, a calm mood”), four variants, intervention and light at 80 % and Warm style at 70 %."><br>
`ai-section-prompt.png` · `a40a6b4` · The AI post-processing section with an own prompt (“Late afternoon light, a calm mood”), four variants, intervention and light at 80 % and Warm style at 70 %. *(re-recorded in v0.1.22: X6, the stored example)*

<a id="c-ai-results-variants"></a><img src="ui/ai-results-variants.png" width="480" alt="The results viewer with the strip of four AI variants under the header; the third one, compared with the render using the divider."><br>
`ai-results-variants.png` · `a40a6b4` · The results viewer with the strip of four AI variants under the header; the third one, compared with the render using the divider.

<a id="c-settings-ai-prompt"></a><img src="ui/settings-ai-prompt.png" width="480" alt="Settings ▸ AI post-processing: the system prompt, with its counter and “Restore default”."><br>
`settings-ai-prompt.png` · `a40a6b4` · Settings ▸ AI post-processing: the system prompt, with its counter and “Restore default”.

#### U10 · Guided tour and AI notices

<a id="c-tour-tools"></a><img src="ui/tour-tools.png" width="480" alt="Step 5 of 31 of the guided tour: the view tools highlighted, with the note that explains them."><br>
`tour-tools.png` · `5f6566e` · Step 5 of 31 of the guided tour: the view tools highlighted, with the note that explains them. *(re-recorded in v0.1.15)*

<a id="c-tour-camera"></a><img src="ui/tour-camera.png" width="480" alt="Step 10 of 31: Camera and focus, with the camera inspector and the bokeh chooser highlighted."><br>
`tour-camera.png` · `5f6566e` · Step 10 of 31: Camera and focus, with the camera inspector and the bokeh chooser highlighted. *(re-recorded in v0.1.15)*

<a id="c-tour-render-ai"></a><img src="ui/tour-render-ai.png" width="480" alt="Step 20 of 31: AI post-processing, folded and off, in the render window."><br>
`tour-render-ai.png` · `5f6566e` · Step 20 of 31: AI post-processing, folded and off, in the render window. *(re-recorded in v0.1.15)*

<a id="c-tour-settings-es"></a><img src="ui/tour-settings-es.png" width="480" alt="Step 26 of 31, in Spanish: Settings ▸ Render engine."><br>
`tour-settings-es.png` · `5f6566e` · Step 26 of 31, in Spanish: Settings ▸ Render engine. *(re-recorded in v0.1.15)*

<a id="c-ai-runtime-warning-render"></a><img src="ui/ai-runtime-warning-render.png" width="480" alt="The render window's AI section warns that the runtime is not installed, with Install (26 MB) and Settings…"><br>
`ai-runtime-warning-render.png` · `5f6566e` · The render window's AI section warns that the runtime is not installed, with Install (26 MB) and Settings…

<a id="c-ai-runtime-warning-settings"></a><img src="ui/ai-runtime-warning-settings.png" width="480" alt="Settings ▸ AI post-processing with the same runtime notice and the Install button."><br>
`ai-runtime-warning-settings.png` · `5f6566e` · Settings ▸ AI post-processing with the same runtime notice and the Install button.

<a id="c-ai-runtime-warning-vc"></a><img src="ui/ai-runtime-warning-vc.png" width="480" alt="The notice that on Windows the Microsoft Visual C++ environment is missing, with Install the runtime, Check again and Settings…"><br>
`ai-runtime-warning-vc.png` · `5f6566e` · The notice that on Windows the Microsoft Visual C++ environment is missing, with Install the runtime, Check again and Settings…

<a id="c-ai-runtime-chooser"></a><img src="ui/ai-runtime-chooser.png" width="480" alt="The “Choose the AI models to download” dialog with the checkbox to also download the runtime (CPU, 26 MB)."><br>
`ai-runtime-chooser.png` · `5f6566e` · The “Choose the AI models to download” dialog with the checkbox to also download the runtime (CPU, 26 MB).

<a id="c-ai-runtime-note"></a><img src="ui/ai-runtime-note.png" width="960" alt="The status bar with the notice “AI: the runtime is not installed”, with Install and Later."><br>
`ai-runtime-note.png` · `5f6566e` · The status bar with the notice “AI: the runtime is not installed”, with Install and Later.

#### L4 · Own lights

<a id="c-lights-add-menu"></a><img src="ui/lights-add-menu.png" width="480" alt="The “+ Add light” list: rectangular area, disc and sphere, point, spot, sun and IES…, with the light glyphs drawn in the viewport."><br>
`lights-add-menu.png` · `af98de0` · The “+ Add light” list: rectangular area, disc and sphere, point, spot, sun and IES…, with the light glyphs drawn in the viewport. *(re-recorded in v0.1.14)*

<a id="c-lights-glyphs-gizmo"></a><img src="ui/lights-glyphs-gizmo.png" width="480" alt="An own light selected with its move gizmo, the light and camera glyphs in the viewport and its inspector (type, azimuth, elevation, coordinates, aim, cone)."><br>
`lights-glyphs-gizmo.png` · `af98de0` · An own light selected with its move gizmo, the light and camera glyphs in the viewport and its inspector (type, azimuth, elevation, coordinates, aim, cone).

<a id="c-lights-look-through"></a><img src="ui/lights-look-through.png" width="480" alt="Look through the spot: the viewport sees the scene from the light, with the exit notice (Esc or “Return to the active camera”)."><br>
`lights-look-through.png` · `af98de0` · Look through the spot: the viewport sees the scene from the light, with the exit notice (Esc or “Return to the active camera”).

<a id="c-lights-spot-aimed"></a><img src="ui/lights-spot-aimed.png" width="480" alt="The spot aimed at the bottle in Fast mode: the circle of light on the label and the cone glyph."><br>
`lights-spot-aimed.png` · `af98de0` · The spot aimed at the bottle in Fast mode: the circle of light on the label and the cone glyph.

<a id="c-lights-spot-full"></a><img src="ui/lights-spot-full.png" width="480" alt="The same spot in Full mode: the tracer draws its penumbra and its shadow."><br>
`lights-spot-full.png` · `af98de0` · The same spot in Full mode: the tracer draws its penumbra and its shadow.

#### E5b-1 · Caustics and own *denoise*

<a id="c-engine-e5b1-denoise-4spp"></a><img src="ui/engine-e5b1-denoise-4spp.png" width="480" alt="A scene at 4 samples per pixel without denoising (left) and with the engine's own denoise (right)."><br>
`engine-e5b1-denoise-4spp.png` · `a75eec7` · A scene at 4 samples per pixel without denoising (left) and with the engine's own denoise (right).

<a id="c-engine-e5b1-bottle-caustics"></a><img src="ui/engine-e5b1-bottle-caustics.png" width="480" alt="The glass bottle at 64 samples without and with caustics (progressive photon map)."><br>
`engine-e5b1-bottle-caustics.png` · `a75eec7` · The glass bottle at 64 samples without and with caustics (progressive photon map).

<a id="c-engine-e5b1-bottle-caustics-final"></a><img src="ui/engine-e5b1-bottle-caustics-final.png" width="480" alt="The same pair, without and with caustics, redone with the phase's final settings."><br>
`engine-e5b1-bottle-caustics-final.png` · `a75eec7` · The same pair, without and with caustics, redone with the phase's final settings.

### v0.1.4 · 2026-10-13

AI post-processing end to end on the desktop, own physical sky, parametric primitives and Scale tool.

#### U9 · Primitives and scale tool

<a id="c-primitives-add-menu"></a><img src="ui/primitives-add-menu.png" width="480" alt="Application menu ▸ Add with the twelve parametric primitives: box, plane, disc, cylinder, pedestal, sphere, cone, torus, capsule, tube, steps and infinity sweep."><br>
`primitives-add-menu.png` · `69f3eca` · Application menu ▸ Add with the twelve parametric primitives: box, plane, disc, cylinder, pedestal, sphere, cone, torus, capsule, tube, steps and infinity sweep.

<a id="c-primitives-base-box"></a><img src="ui/primitives-base-box.png" width="480" alt="A box as a base under the bottle, in Fast mode; the tree also lists a hidden torus and cylinder and the infinity sweep behind."><br>
`primitives-base-box.png` · `69f3eca` · A box as a base under the bottle, in Fast mode; the tree also lists a hidden torus and cylinder and the infinity sweep behind.

<a id="c-primitives-pedestal"></a><img src="ui/primitives-pedestal.png" width="480" alt="A parametric pedestal under the bottle, on the infinity sweep, in Fast mode."><br>
`primitives-pedestal.png` · `69f3eca` · A parametric pedestal under the bottle, on the infinity sweep, in Fast mode.

<a id="c-primitives-pedestal-full"></a><img src="ui/primitives-pedestal-full.png" width="480" alt="The same pedestal in Full mode: the tracer accumulates samples with the studio's light and shadows."><br>
`primitives-pedestal-full.png` · `69f3eca` · The same pedestal in Full mode: the tracer accumulates samples with the studio's light and shadows.

<a id="c-primitive-inspector"></a><img src="ui/primitive-inspector.png" width="480" alt="The inspector's Primitive section: dimensions in mm (radius, height, bevel, segments) that regenerate the part live, and “Convert to mesh”."><br>
`primitive-inspector.png` · `69f3eca` · The inspector's Primitive section: dimensions in mm (radius, height, bevel, segments) that regenerate the part live, and “Convert to mesh”.

<a id="c-scale-tool"></a><img src="ui/scale-tool.png" width="480" alt="The Scale tool: the Move gizmo with only scale handles (a cube per axis and the central point)."><br>
`scale-tool.png` · `69f3eca` · The Scale tool: the Move gizmo with only scale handles (a cube per axis and the central point).

<a id="c-scale-panel"></a><img src="ui/scale-panel.png" width="480" alt="Right click ▸ Scale…: panel with Uniform, Per axis and Custom (mm of width, depth and height with the proportion locked), Apply and Reset."><br>
`scale-panel.png` · `69f3eca` · Right click ▸ Scale…: panel with Uniform, Per axis and Custom (mm of width, depth and height with the proportion locked), Apply and Reset.

### v0.1.3 · 2026-10-13

Detection of graphics cards on Windows. *(No git tag: taken from the “Release v0.1.3” commit.)*

No new screenshots in this version; what it brought and has no screenshot is in “No screenshot”.

### v0.1.2 · 2026-10-13

Desktop fixes (own window, data that survives a restart), dragging a material and box selection, new glass and environment and the AI post-processing interface. *(No git tag: taken from the “Release v0.1.2” commit.)*

#### P3e · Desktop: everything on the launcher

<a id="c-settings-ai-desktop"></a><img src="ui/settings-ai-desktop.png" width="480" alt="Settings ▸ AI post-processing on the desktop with the machine's real graphics card in the GPU row."><br>
`settings-ai-desktop.png` · `398302d` · Settings ▸ AI post-processing on the desktop with the machine's real graphics card in the GPU row.

<a id="c-settings-desktop-paths"></a><img src="ui/settings-desktop-paths.png" width="480" alt="Settings ▸ Desktop: portable mode, data folder, what draws the window and logs folder, with its Open folder button."><br>
`settings-desktop-paths.png` · `398302d` · Settings ▸ Desktop: portable mode, data folder, what draws the window and logs folder, with its Open folder button.

<a id="c-settings-storage-desktop"></a><img src="ui/settings-storage-desktop.png" width="480" alt="Settings ▸ Storage measured by the launcher: space of models, history, library and thumbnails, with Free up and the history limits."><br>
`settings-storage-desktop.png` · `398302d` · Settings ▸ Storage measured by the launcher: space of models, history, library and thumbnails, with Free up and the history limits.

#### U7 · Dragging a material and box selection

<a id="c-material-drag"></a><img src="ui/material-drag.png" width="480" alt="Dragging a catalogue thumbnail (Gold) onto the bottle's body: ghost with the material's name and the target part highlighted."><br>
`material-drag.png` · `093ce11` · Dragging a catalogue thumbnail (Gold) onto the bottle's body: ghost with the material's name and the target part highlighted.

<a id="c-material-drag-tree"></a><img src="ui/material-drag-tree.png" width="480" alt="Dragging a material (Rubber) onto a row of the parts tree: the target row highlighted and the material's ghost."><br>
`material-drag-tree.png` · `093ce11` · Dragging a material (Rubber) onto a row of the parts tree: the target row highlighted and the material's ghost.

<a id="c-box-window"></a><img src="ui/box-window.png" width="480" alt="Box selection from left to right (window): the continuous box picks only what stays entirely inside."><br>
`box-window.png` · `093ce11` · Box selection from left to right (window): the continuous box picks only what stays entirely inside.

<a id="c-box-crossing"></a><img src="ui/box-crossing.png" width="480" alt="Box selection from right to left (crossing): the dashed box picks everything it touches."><br>
`box-crossing.png` · `093ce11` · Box selection from right to left (crossing): the dashed box picks everything it touches.

#### M1 · Whole CAD face

<a id="c-material-drag-faces"></a><img src="ui/material-drag-faces.png" width="480" alt="Dragging a material at Faces level: it is assigned to the whole surface under the cursor (3,456 faces of Body)."><br>
`material-drag-faces.png` · `093ce11` · Dragging a material at Faces level: it is assigned to the whole surface under the cursor (3,456 faces of Body).

<a id="c-box-faces"></a><img src="ui/box-faces.png" width="480" alt="Face selection with the X-ray view: the six faces of a CAD box chosen at once."><br>
`box-faces.png` · `093ce11` · Face selection with the X-ray view: the six faces of a CAD box chosen at once.

#### X4 · Post-processing interface

<a id="c-ai-section-dark"></a><img src="ui/ai-section-dark.png" width="440" alt="The render window's AI post-processing section with the synthetic test service: switch, controls for intervention, light, bounces, wear and style, own prompt, protections, variants and Before and After preview with divider. Dark and light theme."> <a id="c-ai-section-light"></a><img src="ui/ai-section-light.png" width="440" alt="The render window's AI post-processing section with the synthetic test service: switch, controls for intervention, light, bounces, wear and style, own prompt, protections, variants and Before and After preview with divider. Dark and light theme."><br>
`ai-section-dark.png` and `ai-section-light.png` · `693762d` · The render window's AI post-processing section with the synthetic test service: switch, controls for intervention, light, bounces, wear and style, own prompt, protections, variants and Before and After preview with divider. Dark and light theme. *(re-recorded in v0.1.5)* *(`ai-section-light.png` re-recorded in v0.1.18: C1, the factory intervention at 50 and the light theme's secondary text at 4.5:1)* *(both re-recorded in v0.1.22: X6, the stored example and the line on what each control acts on)*

<a id="c-ai-results-viewer"></a><img src="ui/ai-results-viewer.png" width="440" alt="The results viewer with an AI image: Render | AI divider, the guard's report on its own line and the notice that the AI was limited to respect the protections. Dark and light theme."> <a id="c-ai-results-light"></a><img src="ui/ai-results-light.png" width="440" alt="The results viewer with an AI image: Render | AI divider, the guard's report on its own line and the notice that the AI was limited to respect the protections. Dark and light theme."><br>
`ai-results-viewer.png` and `ai-results-light.png` · `693762d` · The results viewer with an AI image: Render | AI divider, the guard's report on its own line and the notice that the AI was limited to respect the protections. Dark and light theme. *(re-recorded in v0.1.5)* *(`ai-results-light.png` re-recorded in v0.1.18: C1, the light theme's secondary text at 4.5:1)*

<a id="c-ai-queue"></a><img src="ui/ai-queue.png" width="480" alt="The queue with a job finished with AI (“AI” column): two thumbnails, the render's and the AI's, in the row and in the history."><br>
`ai-queue.png` · `693762d` · The queue with a job finished with AI (“AI” column): two thumbnails, the render's and the AI's, in the row and in the history. *(re-recorded in v0.1.5)*

#### E5 · Dielectrics, emitters, clearcoat, sky, HDRI

<a id="c-engine-e5-glass-bottle"></a><img src="ui/engine-e5-glass-bottle.png" width="480" alt="Engine render: a solid glass bottle with a gold cap, with refraction and colour absorption, on a light background."><br>
`engine-e5-glass-bottle.png` · `e1b9087` · Engine render: a solid glass bottle with a gold cap, with refraction and colour absorption, on a light background.

<a id="c-engine-e5-materials"></a><img src="ui/engine-e5-materials.png" width="480" alt="The engine's material board: five spheres (red plastic, rough metal, chrome, glass and blue glass)."><br>
`engine-e5-materials.png` · `e1b9087` · The engine's material board: five spheres (red plastic, rough metal, chrome, glass and blue glass).

<a id="c-engine-e5-lamp"></a><img src="ui/engine-e5-lamp.png" width="480" alt="A lamp with an emitting bulb that really lights the scene (red cube, sphere and floor): emitters light."><br>
`engine-e5-lamp.png` · `e1b9087` · A lamp with an emitting bulb that really lights the scene (red cube, sphere and floor): emitters light.

<a id="c-engine-e5-hdri-studio"></a><img src="ui/engine-e5-hdri-studio.png" width="480" alt="Chrome and plastic lit only by a studio HDRI: the reflections show the environment's windows."><br>
`engine-e5-hdri-studio.png` · `e1b9087` · Chrome and plastic lit only by a studio HDRI: the reflections show the environment's windows.

<a id="c-engine-e5-sky-sun"></a><img src="ui/engine-e5-sky-sun.png" width="480" alt="Daytime sky with the SUN setup's sun (55° high, 5200 K) over two spheres."><br>
`engine-e5-sky-sun.png` · `e1b9087` · Daytime sky with the SUN setup's sun (55° high, 5200 K) over two spheres.

<a id="c-engine-e5-sky-golden-hour"></a><img src="ui/engine-e5-sky-golden-hour.png" width="480" alt="The same sky with the GOLDEN_HOUR setup: low, warm sun (12°, 2900 K) from behind."><br>
`engine-e5-sky-golden-hour.png` · `e1b9087` · The same sky with the GOLDEN_HOUR setup: low, warm sun (12°, 2900 K) from behind.

<a id="c-engine-e5-sky-dawn"></a><img src="ui/engine-e5-sky-dawn.png" width="480" alt="The same sky with the DAWN setup: grazing sun (8°, 3600 K) and warm light."><br>
`engine-e5-sky-dawn.png` · `e1b9087` · The same sky with the DAWN setup: grazing sun (8°, 3600 K) and warm light.

### v0.1.1 · 2026-10-13

Check for updates, in Settings. *(No git tag: taken from the “Release v0.1.1” commit.)*

#### No phase · Check for updates (the ROADMAP names it in U6 and U8; P5 completes it)

<a id="c-settings-updates"></a><img src="ui/settings-updates.png" width="480" alt="Settings ▸ Updates: installed version, Check for updates, the new-version notice with Download and Release notes, Check at start-up and last check; the same notice in the status bar."><br>
`settings-updates.png` · `47cd39d` · Settings ▸ Updates: installed version, Check for updates, the new-version notice with Download and Release notes, Check at start-up and last check; the same notice in the status bar. *(re-recorded in v0.1.6)*

### v0.1.0 · 2026-10-13

The first version: interface, importers, Rust engine with Fast and Full modes, render window and queue, settings and desktop.

#### U1 · The interface

<a id="c-dark-studio"></a><img src="ui/dark-studio.png" width="480" alt="The three-column interface in dark theme with a real project, a cooler bag on a gravel bike (111 parts, 2.8 million triangles): parts tree on the left, the project's camera converging in Full mode on the graphics card (319 samples, denoised) in the centre, and the scene inspector with the light-setup catalogue on the right."><br>
`dark-studio.png` · `6a263db` · The three-column interface in dark theme with a real project, a cooler bag on a gravel bike (111 parts, 2.8 million triangles): parts tree on the left, the project's camera converging in Full mode on the graphics card (319 samples, denoised) in the centre, and the scene inspector with the light-setup catalogue on the right. Re-recorded after v0.2.4 (it showed the example bottle in Fast mode).

<a id="c-light-materials"></a><img src="ui/light-materials.png" width="480" alt="The light theme with the material catalogue open on the bag's body, a woven nylon: the Fabric family (cotton, linen, twill, denim, satin, canvas, velvet, felt, knit, technical mesh, microfibre) above the weave's parameters, and the bag converging in Full mode on the graphics card."><br>
`light-materials.png` · `3a55426` · The light theme with the material catalogue open on the bag's body, a woven nylon: the Fabric family (cotton, linen, twill, denim, satin, canvas, velvet, felt, knit, technical mesh, microfibre) above the weave's parameters, and the bag converging in Full mode on the graphics card. Re-recorded after v0.2.4 (it showed the example bottle with the “Other” family).

<a id="c-animation-drawer"></a><img src="ui/animation-drawer.png" width="480" alt="The animation drawer with three shots, four moves (orbit, elevation, push and model spin) and its timeline with the playhead."><br>
`animation-drawer.png` · `3a55426` · The animation drawer with three shots, four moves (orbit, elevation, push and model spin) and its timeline with the playhead.

#### U3 · Move tool and part operations

<a id="c-move-tool"></a><img src="ui/move-tool.png" width="480" alt="The Move tool with its gizmo on the cap and the inspector's Part section: position, rotation, scale, pivot, rest and centre."><br>
`move-tool.png` · `a6897ee` · The Move tool with its gizmo on the cap and the inspector's Part section: position, rotation, scale, pivot, rest and centre.

#### U4 · Own library

<a id="c-library-materials"></a><img src="ui/library-materials.png" width="480" alt="The own library in the material catalogue: the “Mine” family with two saved materials and the Export and Import library buttons."><br>
`library-materials.png` · `92db14a` · The own library in the material catalogue: the “Mine” family with two saved materials and the Export and Import library buttons.

<a id="c-library-save"></a><img src="ui/library-save.png" width="480" alt="Save material as…: the dialog to name the cap's material and save it to the library."><br>
`library-save.png` · `92db14a` · Save material as…: the dialog to name the cap's material and save it to the library.

<a id="c-library-setups"></a><img src="ui/library-setups.png" width="480" alt="What is saved in “Mine”: a product type (“Fragrance, studio A”) and a light setup (“Editorial, warmer edge”), with Export and Import library."><br>
`library-setups.png` · `92db14a` · What is saved in “Mine”: a product type (“Fragrance, studio A”) and a light setup (“Editorial, warmer edge”), with Export and Import library. *(superseded in v0.1.17: with L7, *Mine* is a value of the Lights group's Style filter; see `light-lights.png`)*

<a id="c-library-studios"></a><img src="ui/library-studios.png" width="480" alt="The Studios tab with the saved studio “Perfume hero” (fragrance, editorial), the save notice and Export and Import library."><br>
`library-studios.png` · `92db14a` · The Studios tab with the saved studio “Perfume hero” (fragrance, editorial), the save notice and Export and Import library.

#### E4 · The engine in the browser

<a id="c-viewport-fast"></a><img src="ui/viewport-fast.png" width="480" alt="The viewport in Fast mode: the rasterised preview of the example bottle, at 3 ms per frame."><br>
`viewport-fast.png` · `3a5bbc7` · The viewport in Fast mode: the rasterised preview of the example bottle, at 3 ms per frame.

<a id="c-viewport-full"></a><img src="ui/viewport-full.png" width="480" alt="The viewport in Full mode: the engine's tracer accumulates samples in the browser (143 samples, 3 workers with SIMD)."><br>
`viewport-full.png` · `3a5bbc7` · The viewport in Full mode: the engine's tracer accumulates samples in the browser (143 samples, 3 workers with SIMD).

<a id="c-render-output"></a><img src="ui/render-output.png" width="480" alt="The image of a final 1920 × 1080 render made with the engine: the example bottle on a plain dark background."><br>
`render-output.png` · `3a5bbc7` · The image of a final 1920 × 1080 render made with the engine: the example bottle on a plain dark background.

#### U5 · Render window and results viewer

<a id="c-render-window-image"></a><img src="ui/render-window-image.png" width="480" alt="The Render window, Image tab: name with template, folder, format (PNG, JPEG, EXR, TIFF, RAW), size in pixels or in print and quality by samples."><br>
`render-window-image.png` · `3ccbb2f` · The Render window, Image tab: name with template, folder, format (PNG, JPEG, EXR, TIFF, RAW), size in pixels or in print and quality by samples. *(re-recorded in v0.1.17)*

<a id="c-render-window-animation"></a><img src="ui/render-window-animation.png" width="480" alt="The Render window, Animation tab: range, frames per second, output as video or frame sequence (video is no longer “coming soon”) and frame size."><br>
`render-window-animation.png` · `3ccbb2f` · The Render window, Animation tab: range, frames per second, output as video or frame sequence (video is no longer “coming soon”) and frame size. *(re-recorded in v0.1.17)*

<a id="c-queue-drawer"></a><img src="ui/queue-drawer.png" width="480" alt="The queue drawer with three jobs (done, rendering and waiting; one is a camera track) and the results history."><br>
`queue-drawer.png` · `3ccbb2f` · The queue drawer with three jobs (done, rendering and waiting; one is a camera track) and the results history. *(re-recorded in v0.1.17)*

<a id="c-results-split"></a><img src="ui/results-split.png" width="480" alt="The results viewer comparing two renders with the divider (copper against metallic paint), with zoom, data and Save again."><br>
`results-split.png` · `3ccbb2f` · The results viewer comparing two renders with the divider (copper against metallic paint), with zoom, data and Save again. *(re-recorded in v0.1.17)*

#### I2 · STEP and IGES

<a id="c-import-step"></a><img src="ui/import-step.png" width="480" alt="A STEP assembly imported in the light theme: the “Bottle” group with two parts, the blue body and the red cap, with the CAD's colours, and the 75 mm size detected on import."><br>
`import-step.png` · `a6a53b7` · A STEP assembly imported in the light theme: the “Bottle” group with two parts, the blue body and the red cap, with the CAD's colours, and the 75 mm size detected on import.

#### P2 · Desktop: own launcher, portables and installer

<a id="c-desktop-linux"></a><img src="ui/desktop-linux.png" width="480" alt="The desktop application on Linux, in light theme: the viewport in Full mode with the native engine (4 threads, AVX2) and, at the foot, the render controls (Draft, Preview and Final, PNG, JPEG or EXR format)."><br>
`desktop-linux.png` · `6b4cf0f` · The desktop application on Linux, in light theme: the viewport in Full mode with the native engine (4 threads, AVX2) and, at the foot, the render controls (Draft, Preview and Final, PNG, JPEG or EXR format).

#### U6 · Settings window and model manager

<a id="c-settings-general"></a><img src="ui/settings-general.png" width="480" alt="Settings ▸ General: language (English or Spanish), theme, what opens at start-up, interface units and recovery."><br>
`settings-general.png` · `2078559` · Settings ▸ General: language (English or Spanish), theme, what opens at start-up, interface units and recovery.

<a id="c-settings-accessibility"></a><img src="ui/settings-accessibility.png" width="480" alt="Settings ▸ Accessibility in light theme: interface size at 150 %, text size, high contrast on, reduce motion, focus always visible, tooltip delay and progress announcements for screen readers."><br>
`settings-accessibility.png` · `2078559` · Settings ▸ Accessibility in light theme: interface size at 150 %, text size, high contrast on, reduce motion, focus always visible, tooltip delay and progress announcements for screen readers.

<a id="c-settings-engine"></a><img src="ui/settings-engine.png" width="480" alt="Settings ▸ Render engine: engine, threads, SIMD, when Full mode stops and “Measure performance” (1.08 M samples per second)."><br>
`settings-engine.png` · `2078559` · Settings ▸ Render engine: engine, threads, SIMD, when Full mode stops and “Measure performance” (1.08 M samples per second).

<a id="c-settings-ai-models"></a><img src="ui/settings-ai-models.png" width="480" alt="Settings ▸ AI post-processing: the catalogue's model list with licence and size, and a download in progress with Pause and Cancel."><br>
`settings-ai-models.png` · `2078559` · Settings ▸ AI post-processing: the catalogue's model list with licence and size, and a download in progress with Pause and Cancel.

<a id="c-settings-desktop"></a><img src="ui/settings-desktop.png" width="480" alt="Settings ▸ AI post-processing on the desktop: the “Choose the AI models to download” dialog, with the one recommended for the machine ticked."><br>
`settings-desktop.png` · `a45825d` · Settings ▸ AI post-processing on the desktop: the “Choose the AI models to download” dialog, with the one recommended for the machine ticked.

---

## By feature

The index for the `README.md`: the screenshots by area, newest first (the link jumps to “By version”). In each area **a proposal for the README** is marked; it is only a proposal, the decision is the lead's.

### Interface and scene editing

**Proposal for the README:** [`primitives-pedestal-full.png`](#c-primitives-pedestal-full) (v0.1.4): the whole interface with the viewport in Full: parts tree, pedestal and infinity sweep, and the light-setup catalogue.

- [`paint-layers-tree.png`](#c-paint-layers-tree) · Unreleased · E7c, the paint layers in the scene tree
- [`toolbar-left.png`](#c-toolbar-left) and [`toolbar-left-touch.png`](#c-toolbar-left-touch) · Unreleased · the toolbar on the left
- [`brush-live-paint.png`](#c-brush-live-paint) · Unreleased · E7c, the brush painting live
- [`brush-surface-cursor.png`](#c-brush-surface-cursor) · Unreleased · E7c, the brush following the surface
- [`brush-panel-after-1000.png`](#c-brush-panel-after-1000) (before: [`brush-panel-before-1000.png`](#c-brush-panel-before-1000)) · Unreleased · E7c, the brush's panel
- [`m5a-woven.png`](#c-m5a-woven) · Unreleased · M5a
- [`responsive-after-1180.png`](#c-responsive-after-1180) (before: [`responsive-before-1180.png`](#c-responsive-before-1180)) · Unreleased · responsive layout fix
- [`responsive-after-1000.png`](#c-responsive-after-1000) (before: [`responsive-before-1000.png`](#c-responsive-before-1000)) · Unreleased · responsive layout fix
- [`s8-strands.png`](#c-s8-strands) · Unreleased · S8
- [`s5-volumes.png`](#c-s5-volumes) · Unreleased · S5
- [`s6-smoke.png`](#c-s6-smoke) · Unreleased · S6
- [`s1-scatter.png`](#c-s1-scatter) · Unreleased · S1
- [`presentation-mode.png`](#c-presentation-mode) · v0.2.7 · Y3
- [`first-use-physics.png`](#c-first-use-physics) · v0.2.6 · First-use guides
- [`u15-light-fields.png`](#c-u15-light-fields) · v0.1.17 · U15
- [`u15-part-triplets.png`](#c-u15-part-triplets) · v0.1.17 · U15
- [`primitives-add-menu.png`](#c-primitives-add-menu) · v0.1.4 · U9
- [`primitives-base-box.png`](#c-primitives-base-box) · v0.1.4 · U9
- [`primitives-pedestal.png`](#c-primitives-pedestal) · v0.1.4 · U9
- [`primitives-pedestal-full.png`](#c-primitives-pedestal-full) · v0.1.4 · U9 **← proposal**
- [`primitive-inspector.png`](#c-primitive-inspector) · v0.1.4 · U9
- [`scale-tool.png`](#c-scale-tool) · v0.1.4 · U9
- [`scale-panel.png`](#c-scale-panel) · v0.1.4 · U9
- [`box-window.png`](#c-box-window) · v0.1.2 · U7
- [`box-crossing.png`](#c-box-crossing) · v0.1.2 · U7
- [`box-faces.png`](#c-box-faces) · v0.1.2 · M1
- [`dark-studio.png`](#c-dark-studio) · v0.1.0 · U1
- [`viewport-fast.png`](#c-viewport-fast) · v0.1.0 · E4
- [`move-tool.png`](#c-move-tool) · v0.1.0 · U3

### Import

**Proposal for the README:** [`import-step.png`](#c-import-step) (v0.1.0): the only import screenshot: a STEP assembly with its CAD colours.

- [`import-step.png`](#c-import-step) · v0.1.0 · I2 **← proposal**
- [`import-native-solidworks.png`](#c-import-native-solidworks) · v0.1.29 · I4
- [`import-missing-files.png`, `import-missing-files-dark.png`](#c-import-missing-files) · v0.1.31 · no phase

### Materials and nodes

**Proposal for the README:** [`material-nodes.png`](#c-material-nodes) (v0.1.6): the node-based material editor with the marble and its result sphere.

- [`m5b-fuzz.png`](#c-m5b-fuzz) · Unreleased · M5b
- [`gpu-fuzz.png`](#c-gpu-fuzz) · Unreleased · M5b
- [`m7-films.png`](#c-m7-films) · Unreleased · M7
- [`brush.png`](#c-brush) · v0.2.7 · E7c
- [`uv-editor.png`](#c-uv-editor) · v0.2.7 · Y10
- [`m4-metals.png`](#c-m4-metals) · v0.2.7 · M4
- [`tyre-materials.png`](#c-tyre-materials) · v0.2.1 · M6
- [`tyre-materials-close.png`](#c-tyre-materials-close) · v0.2.1 · M6
- [`m3b-graphs.png`](#c-m3b-graphs) · v0.1.12 · M3b
- [`m3b-wood.png`](#c-m3b-wood) · v0.1.12 · M3b
- [`textures-fast.png`](#c-textures-fast) · v0.1.6 · M2a
- [`textures-inspector.png`](#c-textures-inspector) · v0.1.6 · M2a
- [`textures-inspector-light.png`](#c-textures-inspector-light) · v0.1.6 · M2a
- [`box-projection.png`](#c-box-projection) · v0.1.6 · M2a
- [`label-placed.png`](#c-label-placed) · v0.1.6 · M2a
- [`material-nodes.png`](#c-material-nodes) · v0.1.6 · M3a **← proposal**
- [`material-nodes-preview.png`](#c-material-nodes-preview) · v0.1.6 · M3a
- [`m3e-fabric-fast.png`](#c-m3e-fabric-fast) · v0.1.20 · M3e
- [`m3d-wood-fast.png`](#c-m3d-wood-fast) · v0.1.20 · M3d
- [`material-nodes-wood.png`](#c-material-nodes-wood) · v0.1.19 · M3c
- [`material-drag.png`](#c-material-drag) · v0.1.2 · U7
- [`material-drag-tree.png`](#c-material-drag-tree) · v0.1.2 · U7
- [`material-drag-faces.png`](#c-material-drag-faces) · v0.1.2 · M1
- [`light-materials.png`](#c-light-materials) · v0.1.0 · U1
- [`library-materials.png`](#c-library-materials) · v0.1.0 · U4
- [`library-save.png`](#c-library-save) · v0.1.0 · U4

### Light and studios

**Proposal for the README:** [`sets-catalogue.png`](#c-sets-catalogue) (v0.1.6): the studio sets with their thumbnails and a set already applied to the bottle.

- [`w1-pins.png`](#c-w1-pins) · Unreleased · W1
- [`w1-pins-sheet.png`](#c-w1-pins-sheet) · Unreleased · W1
- [`l11-light-shaping.png`](#c-l11-light-shaping) · Unreleased · L11
- [`l10-direct.png`](#c-l10-direct) · Unreleased · L10
- [`l10-orbit.png`](#c-l10-orbit) · Unreleased · L10
- [`environments.png`](#c-environments) · v0.2.7 · W2
- [`light-mix.png`](#c-light-mix) · v0.2.0 · K8
- [`light-mix-evening.png`](#c-light-mix-evening) · v0.2.0 · K8
- [`light-sets.png`](#c-light-sets) · v0.1.17 · L7
- [`light-lights.png`](#c-light-lights) · v0.1.17 · L7
- [`light-question.png`](#c-light-question) · v0.1.17 · L7
- [`light-thumb-sizes.png`](#c-light-thumb-sizes) · v0.1.17 · L7
- [`ies-light.png`](#c-ies-light) · v0.1.14 · L5
- [`ies-light-full.png`](#c-ies-light-full) · v0.1.14 · L5
- [`sets-catalogue.png`](#c-sets-catalogue) · v0.1.6 · L6 **← proposal**
- [`lights-add-menu.png`](#c-lights-add-menu) · v0.1.5 · L4
- [`lights-glyphs-gizmo.png`](#c-lights-glyphs-gizmo) · v0.1.5 · L4
- [`lights-look-through.png`](#c-lights-look-through) · v0.1.5 · L4
- [`lights-spot-aimed.png`](#c-lights-spot-aimed) · v0.1.5 · L4
- [`lights-spot-full.png`](#c-lights-spot-full) · v0.1.5 · L4
- [`library-setups.png`](#c-library-setups) · v0.1.0 · U4
- [`library-studios.png`](#c-library-studios) · v0.1.0 · U4
- [`env-hdri-library.png`](#c-env-hdri-library) · v0.2.0 · no phase

### Camera and lens

**Proposal for the README:** [`camera-bokeh.png`](#c-camera-bokeh) (v0.1.6): the chooser of twenty bokeh types with thumbnails rendered by the engine.

- [`o7-lens-generator.png`](#c-o7-lens-generator) · unreleased · O7
- [`o6-lens-effects.png`](#c-o6-lens-effects) · v0.2.7 · O6
- [`o3-veiling-glare.png`](#c-o3-veiling-glare) · v0.2.7 · O3
- [`composition-guides.png`](#c-composition-guides) · v0.2.6 · Y5
- [`o5-stack-compare.png`](#c-o5-stack-compare) · v0.2.0 · O5
- [`o5-stack-inspector.png`](#c-o5-stack-inspector) · v0.2.0 · O5
- [`lens-glass-fast.png`](#c-lens-glass-fast) · v0.1.21 · S3b
- [`lens-glass.png`](#c-lens-glass) · v0.1.20 · S3
- [`o2c-lens-editor.png`](#c-o2c-lens-editor) · v0.1.19 · O2c
- [`o2c-lens-modified.png`](#c-o2c-lens-modified) · v0.1.19 · O2c
- [`o4-simple-optics.png`](#c-o4-simple-optics) · v0.1.18 · O4
- [`o4-tilt-overlay.png`](#c-o4-tilt-overlay) · v0.1.18 · O4
- [`o4-traced-more.png`](#c-o4-traced-more) · v0.1.18 · O4
- [`o4-traced-tilt.png`](#c-o4-traced-tilt) · v0.1.18 · O4
- [`k3-verticals.png`](#c-k3-verticals) · v0.1.17 · K3
- [`k3-panorama.png`](#c-k3-panorama) · v0.1.17 · K3
- [`lens-hover.png`](#c-lens-hover) · v0.1.8 · O2b
- [`lens-hover-dark.png`](#c-lens-hover-dark) · v0.1.8 · O2b
- [`lens-hover-chip.png`](#c-lens-hover-chip) · v0.1.8 · O2b
- [`lens-editor.png`](#c-lens-editor) · v0.1.7 · O2
- [`lens-section.png`](#c-lens-section) · v0.1.7 · O2
- [`lens-filters.png`](#c-lens-filters) · v0.1.7 · O3a
- [`camera-bokeh.png`](#c-camera-bokeh) · v0.1.6 · O1 **← proposal**
- [`camera-optics.png`](#c-camera-optics) · v0.1.6 · O1
- [`camera-menu.png`](#c-camera-menu) · v0.1.6 · no phase
- [`camera-edit.png`](#c-camera-edit) · v0.1.6 · no phase
- [`camera-section.png`](#c-camera-section) · v0.1.6 · no phase
- [`camera-aspect.png`](#c-camera-aspect) · v0.1.6 · U13
- [`c2-focal-switch.png`](#c-c2-focal-switch) · v0.1.19 · C2
- [`f1-focus-inspector.png`](#c-f1-focus-inspector) · v0.1.18 · F1
- [`f1-focus-marker.png`](#c-f1-focus-marker) · v0.1.18 · F1
- [`f1-focus-sheet.png`](#c-f1-focus-sheet) · v0.1.18 · F1

### Render and queue

**Proposal for the README:** [`queue-live-dark.png`](#c-queue-live-dark) (v0.1.9): the queue with the live view of the job being rendered.

- [`k6-dimensions.png`](#c-k6-dimensions) · v0.2.7 · K6
- [`k6-variant-sheet.png`](#c-k6-variant-sheet) · v0.2.7 · K6
- [`render-region.png`](#c-render-region) · v0.2.7 · E5b-2
- [`fast-floor-reflection.png`](#c-fast-floor-reflection) · v0.2.7 · E5b-2
- [`line-drawing.png`](#c-line-drawing) · v0.2.7 · Y6
- [`material-sheet.png`](#c-material-sheet) · v0.2.7 · Y9
- [`n5-motion-blur.png`](#c-n5-motion-blur) · v0.2.7 · N5
- [`l8-light-linking.png`](#c-l8-light-linking) · v0.2.7 · L8
- [`material-sheet-result.png`](#c-material-sheet-result) · v0.2.7 · Y9
- [`shadow-reflection-window.png`](#c-shadow-reflection-window) · v0.2.0 · K8
- [`shadow-reflection-layers.png`](#c-shadow-reflection-layers) · v0.2.0 · K8
- [`output-templates.png`](#c-output-templates) · v0.2.0 · R1
- [`output-results.png`](#c-output-results) · v0.2.0 · R1
- [`render-colour-space.png`](#c-render-colour-space) · v0.2.0 · C3
- [`viewer360-product-page.png`](#c-viewer360-product-page) · v0.2.6 · Y1
- [`viewer360-product-photo.png`](#c-viewer360-product-photo) · v0.2.6 · Y1
- [`viewer360-window.png`](#c-viewer360-window) · v0.2.0 · R2
- [`viewer360-done.png`](#c-viewer360-done) · v0.2.0 · R2
- [`viewer360-page.png`](#c-viewer360-page) · v0.2.0 · R2
- [`batch-window.png`](#c-batch-window) · v0.1.17 · N2
- [`batch-queue.png`](#c-batch-queue) · v0.1.17 · N2
- [`batch-queue-adopt.png`](#c-batch-queue-adopt) · v0.1.19 · N2b
- [`render-window-video.png`](#c-render-window-video) · v0.1.16 · N1
- [`queue-live.png`](#c-queue-live) · v0.1.9 · U14
- [`queue-live-dark.png`](#c-queue-live-dark) · v0.1.9 · U14 **← proposal**
- [`render-size-from-camera.png`](#c-render-size-from-camera) · v0.1.6 · U13
- [`render-format-tiff.png`](#c-render-format-tiff) · v0.1.6 · U12
- [`render-output.png`](#c-render-output) · v0.1.0 · E4
- [`render-window-image.png`](#c-render-window-image) · v0.1.0 · U5
- [`render-window-animation.png`](#c-render-window-animation) · v0.1.0 · U5
- [`queue-drawer.png`](#c-queue-drawer) · v0.1.0 · U5
- [`results-split.png`](#c-results-split) · v0.1.0 · U5

### Engine and quality

**Proposal for the README:** [`engine-e5b1-bottle-caustics.png`](#c-engine-e5b1-bottle-caustics) (v0.1.5): the glass bottle without and with caustics: what the engine does and a preview does not.

- [`g15-equal-time.png`](#c-g15-equal-time) · Unreleased · G15, the card against the engine at equal time
- [`g15-gpu-spot-point.png`](#c-g15-gpu-spot-point) · Unreleased · G15, caustics of a spot and a point light
- [`e15-glass-guides.png`](#c-e15-glass-guides) · Unreleased · E15, the denoiser through glass

- [`e14-glass-depth.png`](#c-e14-glass-depth) · Unreleased · E14
- [`gpu-lens-stack.png`](#c-gpu-lens-stack) · Unreleased · E14
- [`gpu-pins.png`](#c-gpu-pins) · Unreleased · W1
- [`gpu-fuzz.png`](#c-gpu-fuzz) · Unreleased · M5b
- [`gpu-film.png`](#c-gpu-film) · Unreleased · M7
- [`gpu-light-shapes.png`](#c-gpu-light-shapes) · Unreleased · L11
- [`gpu-woven.png`](#c-gpu-woven) · Unreleased · M5a
- [`gpu-setting.png`](#c-gpu-setting) · v0.2.0 · G2
- [`gpu-meter.png`](#c-gpu-meter) · v0.2.0 · G2
- [`gpu-cpu.png`](#c-gpu-cpu) · v0.2.0 · G1
- [`gpu-environment.png`](#c-gpu-environment) · v0.2.0 · G4
- [`gpu-textures.png`](#c-gpu-textures) · v0.2.0 · G5
- [`gpu-images.png`](#c-gpu-images) · v0.2.0 · G5
- [`gpu-glass.png`](#c-gpu-glass) · v0.2.0 · G6
- [`gpu-project-glass.png`](#c-gpu-project-glass) · v0.2.0 · G6
- [`gpu-programs.png`](#c-gpu-programs) · v0.2.2 · G7
- [`gpu-project-tyre.png`](#c-gpu-project-tyre) · v0.2.2 · G7
- [`gpu-project-wear.png`](#c-gpu-project-wear) · v0.2.2 · G7
- [`gpu-patterns.png`](#c-gpu-patterns) · v0.2.2 · G8
- [`gpu-project-wood.png`](#c-gpu-project-wood) · v0.2.2 · G8
- [`gpu-caustics.png`](#c-gpu-caustics) · v0.2.7 · G13
- [`gpu-passes.png`](#c-gpu-passes) · v0.2.7 · G14
- [`gpu-effects.png`](#c-gpu-effects) · v0.2.6 · G12
- [`gpu-camera.png`](#c-gpu-camera) · v0.2.6 · G11
- [`gpu-lights.png`](#c-gpu-lights) · v0.2.6 · G10
- [`gpu-media.png`](#c-gpu-media) · v0.2.6 · G9
- [`section-fast.png`](#c-section-fast) · v0.1.14 · Q1
- [`section-full.png`](#c-section-full) · v0.1.14 · Q1
- [`render-window-noise.png`](#c-render-window-noise) · v0.1.13 · E10
- [`meter-adaptive.png`](#c-meter-adaptive) · v0.1.13 · E10
- [`denoise-live.png`](#c-denoise-live) · v0.1.6 · U11
- [`denoise-strength.png`](#c-denoise-strength) · v0.1.6 · U11b
- [`settings-aa.png`](#c-settings-aa) · v0.1.6 · E11
- [`meter-filter.png`](#c-meter-filter) · v0.1.6 · E11
- [`engine-e5b1-denoise-4spp.png`](#c-engine-e5b1-denoise-4spp) · v0.1.5 · E5b-1
- [`engine-e5b1-bottle-caustics.png`](#c-engine-e5b1-bottle-caustics) · v0.1.5 · E5b-1 **← proposal**
- [`engine-e5b1-bottle-caustics-final.png`](#c-engine-e5b1-bottle-caustics-final) · v0.1.5 · E5b-1
- [`engine-e5-glass-bottle.png`](#c-engine-e5-glass-bottle) · v0.1.2 · E5
- [`engine-e5-materials.png`](#c-engine-e5-materials) · v0.1.2 · E5
- [`engine-e5-lamp.png`](#c-engine-e5-lamp) · v0.1.2 · E5
- [`engine-e5-hdri-studio.png`](#c-engine-e5-hdri-studio) · v0.1.2 · E5
- [`engine-e5-sky-sun.png`](#c-engine-e5-sky-sun) · v0.1.2 · E5
- [`engine-e5-sky-golden-hour.png`](#c-engine-e5-sky-golden-hour) · v0.1.2 · E5
- [`engine-e5-sky-dawn.png`](#c-engine-e5-sky-dawn) · v0.1.2 · E5
- [`viewport-full.png`](#c-viewport-full) · v0.1.0 · E4

### Animation

**Proposal for the README:** [`explode-types.png`](#c-explode-types) (v0.1.6): the bottle's exploded views by type, four frames of each.

- [`animation-n1-wizard.png`](#c-animation-n1-wizard) · v0.1.16 · N1
- [`animation-n1-cards.png`](#c-animation-n1-cards) · v0.1.16 · N1
- [`animation-n1-curve.png`](#c-animation-n1-curve) · v0.1.16 · N1
- [`animation-timeline.png`](#c-animation-timeline) · v0.1.6 · N6
- [`explode-types.png`](#c-explode-types) · v0.1.6 · N6 **← proposal**
- [`animation-drawer.png`](#c-animation-drawer) · v0.1.0 · U1

### Physics and ambient

**Proposal for the README:** [`physics-drop.png`](#c-physics-drop) (v0.1.6): before and after “Drop”: three bodies in the air and at rest on the floor.

- [`physics-bar.png`](#c-physics-bar) · v0.1.6 · S2
- [`physics-drop.png`](#c-physics-drop) · v0.1.6 · S2 **← proposal**
- [`physics-drop-strip.png`](#c-physics-drop-strip) · v0.1.6 · S2
- [`ambient-drops.png`](#c-ambient-drops) · v0.1.20 · S3
- [`ambient-mix.png`](#c-ambient-mix) · v0.1.20 · S3
- [`physics-rain.png`](#c-physics-rain) · v0.1.21 · S3b
- [`ambient-shape.png`](#c-ambient-shape) · v0.1.21 · S3b
- [`physics-rain-set.png`](#c-physics-rain-set) · v0.1.21 · S3c
- [`physics-rain-air.png`](#c-physics-rain-air) · v0.1.22 · S3d
- [`rain-organic.png`](#c-rain-organic) · v0.1.22 · S3f (re-recorded in v0.1.28, S3g)
- [`physics-rain-floor.png`](#c-physics-rain-floor) · v0.1.23 · S3e
- [`rain-moving.png`](#c-rain-moving) · v0.1.23 · S3e
- [`rain-floor.png`](#c-rain-floor) · v0.1.23 · S3e
- [`dust-motes.png`](#c-dust-motes) · v0.1.23 · S3e
- [`physics-inspector.png`](#c-physics-inspector) · v0.1.23 · U16 (re-recorded in v0.1.28, S3g)
- [`physics-drawer-summary.png`](#c-physics-drawer-summary) · v0.1.23 · U16
- [`cloth-drape.png`](#c-cloth-drape) · v0.1.23 · S9
- [`cloth-sheet.png`](#c-cloth-sheet) · v0.1.23 · S9
- [`cloth-inspector.png`](#c-cloth-inspector) · v0.1.23 · S9
- [`cloth-material.png`](#c-cloth-material) · v0.1.32 · S9c
- [`workspaces.png`](#c-workspaces) · v0.1.33 · WS1
- [`animator.png`](#c-animator) · v0.1.33 · WS2
- [`camera-moves.png`](#c-camera-moves) · v0.2.7 · N4
- [`camera-walk.png`](#c-camera-walk) · v0.2.7 · N3
- [`project-results.png`](#c-project-results) · v0.1.33 · WS2
- [`video-workspace.png`](#c-video-workspace) · v0.1.33 · WS3
- [`video-media.png`](#c-video-media) · v0.2.0 · N7
- [`physics-workspace.png`](#c-physics-workspace) · v0.1.33 · WS4
- [`physics-recording.png`](#c-physics-recording) · v0.1.34 · WS5
- [`image-adjustments.png`](#c-image-adjustments) · v0.1.34 · E5b-2a
- [`wear.png`](#c-wear) · v0.1.34 · E7
- [`wear-sheet.png`](#c-wear-sheet) · v0.1.34 · E7
- [`wear-around.png`](#c-wear-around) · v0.2.0 · E7b
- [`wear-fast-variants.png`](#c-wear-fast-variants) · v0.2.0 · E7b
- [`variants.png`](#c-variants) · v0.1.34 · V1
- [`cloth-bar.png`](#c-cloth-bar) · v0.1.23 · S9
- [`liquid-pour.png`](#c-liquid-pour) · v0.1.28 · S7
- [`liquid-sheet.png`](#c-liquid-sheet) · v0.1.28 · S7
- [`liquid-source.png`](#c-liquid-source) · v0.1.32 · S7b
- [`rain-bottle.png`](#c-rain-bottle) · v0.1.28 · S3g
- [`cloth-cap.png`](#c-cloth-cap) · v0.1.28 · S9
- [`cloth-cusick.png`](#c-cloth-cusick) · v0.1.28 · S9
- [`ambient-section.png`](#c-ambient-section) · v0.1.6 · S4a
- [`rain-drops.png`](#c-rain-drops) · v0.2.3 · S3
- [`ambient-gallery.png`](#c-ambient-gallery) · v0.1.6 · S4a

### Interiors

**Proposal for the README:** [`scene-type-interior.png`](#c-scene-type-interior) (v0.1.15): the Interior scene type with the seven light recipes for window, lamps and blue hour.

- [`k5-guiding.png`](#c-k5-guiding) · Unreleased · K5, path guiding against K4 in the window room
- [`k5-guiding-switch.png`](#c-k5-guiding-switch) · Unreleased · K5, Render ▸ Advanced ▸ Path guiding
- [`k4-interior-recipes.png`](#c-k4-interior-recipes) · Unreleased · K4, the seven interior recipes with their numbers
- [`k3-verticals.png`](#c-k3-verticals) · v0.1.17 · K3
- [`k3-plan.png`](#c-k3-plan) · v0.1.17 · K3
- [`k3-plan-fast.png`](#c-k3-plan-fast) · v0.1.17 · K3
- [`k3-panorama.png`](#c-k3-panorama) · v0.1.17 · K3
- [`scene-type-interior.png`](#c-scene-type-interior) · v0.1.15 · K1 **← proposal**

### AI

**Proposal for the README:** [`ai-results-viewer.png`](#c-ai-results-viewer) (v0.1.2): the AI result compared with the render using the divider and the guard's report.

- [`ai-x6-example-dark.png`](#c-ai-x6-example-dark) · v0.1.22 · X6
- [`ai-x6-example-light.png`](#c-ai-x6-example-light) · v0.1.22 · X6
- [`ai-x6-style.png`](#c-ai-x6-style) · v0.1.22 · X6
- [`ai-x6-mine.png`](#c-ai-x6-mine) · v0.1.22 · X6
- [`ai-x6-example-es.png`](#c-ai-x6-example-es) · v0.1.22 · X6
- [`settings-ai-api.png`](#c-settings-ai-api) · v0.1.22 · X7
- [`settings-ai-api-preset.png`](#c-settings-ai-api-preset) · v0.1.22 · X7
- [`ai-api-consent.png`](#c-ai-api-consent) · v0.1.22 · X7
- [`ai-api-section.png`](#c-ai-api-section) · v0.1.22 · X7
- [`ai-section-prompt.png`](#c-ai-section-prompt) · v0.1.5 · X4b
- [`ai-results-variants.png`](#c-ai-results-variants) · v0.1.5 · X4b
- [`settings-ai-prompt.png`](#c-settings-ai-prompt) · v0.1.5 · X4b
- [`ai-runtime-warning-render.png`](#c-ai-runtime-warning-render) · v0.1.5 · U10
- [`ai-runtime-warning-settings.png`](#c-ai-runtime-warning-settings) · v0.1.5 · U10
- [`ai-runtime-warning-vc.png`](#c-ai-runtime-warning-vc) · v0.1.5 · U10
- [`ai-runtime-chooser.png`](#c-ai-runtime-chooser) · v0.1.5 · U10
- [`ai-runtime-note.png`](#c-ai-runtime-note) · v0.1.5 · U10
- [`settings-ai-desktop.png`](#c-settings-ai-desktop) · v0.1.2 · P3e
- [`ai-section-dark.png`](#c-ai-section-dark) · v0.1.2 · X4
- [`ai-section-light.png`](#c-ai-section-light) · v0.1.2 · X4
- [`ai-results-viewer.png`](#c-ai-results-viewer) · v0.1.2 · X4 **← proposal**
- [`ai-results-light.png`](#c-ai-results-light) · v0.1.2 · X4
- [`ai-queue.png`](#c-ai-queue) · v0.1.2 · X4
- [`settings-ai-models.png`](#c-settings-ai-models) · v0.1.0 · U6
- [`settings-desktop.png`](#c-settings-desktop) · v0.1.0 · U6

### Doctor

**Proposal for the README:** [`doctor-engine.png`](#c-doctor-engine) (v0.1.15): the Doctor with the scene and engine checks, and its Fix all.

- [`doctor-engine.png`](#c-doctor-engine) · v0.1.15 · D1 **← proposal**

### Settings, desktop and plugins

**Proposal for the README:** [`desktop-linux.png`](#c-desktop-linux) (v0.1.0): the desktop application with the native engine (4 threads, AVX2) in the Full viewport.

- [`settings-cli-mcp.png`](#c-settings-cli-mcp) · v0.1.30 · P8b
- [`android-tablet.png`](#c-android-tablet) · v0.1.29 · P9
- [`u15-settings-sliders.png`](#c-u15-settings-sliders) · v0.1.17 · U15
- [`settings-plugins.png`](#c-settings-plugins) · v0.1.6 · P6
- [`render-plugins-film.png`](#c-render-plugins-film) · v0.1.6 · P6
- [`update-install.png`](#c-update-install) · v0.1.6 · P5
- [`settings-desktop-paths.png`](#c-settings-desktop-paths) · v0.1.2 · P3e
- [`settings-storage-desktop.png`](#c-settings-storage-desktop) · v0.1.2 · P3e
- [`settings-updates.png`](#c-settings-updates) · v0.1.1 · no phase
- [`settings-general.png`](#c-settings-general) · v0.1.0 · U6
- [`settings-engine.png`](#c-settings-engine) · v0.1.0 · U6
- [`desktop-linux.png`](#c-desktop-linux) · v0.1.0 · P2 **← proposal**

### Accessibility and tour

**Proposal for the README:** [`tour-camera.png`](#c-tour-camera) (v0.1.5): a step of the 31-step guided tour over the real interface.

- [`tour-tools.png`](#c-tour-tools) · v0.1.5 · U10
- [`tour-camera.png`](#c-tour-camera) · v0.1.5 · U10 **← proposal**
- [`tour-render-ai.png`](#c-tour-render-ai) · v0.1.5 · U10
- [`tour-settings-es.png`](#c-tour-settings-es) · v0.1.5 · U10
- [`settings-accessibility.png`](#c-settings-accessibility) · v0.1.0 · U6

---

## No screenshot

Features from `CHANGELOG.md` that have no screenshot in `docs/ui/`, or only a partial one, to be made later. Almost everything that is missing is what changes the engine and not the interface (there is no button to show: a rendered image is needed, with `rt` or with the viewport in Full) or what only exists on Windows. Several contact sheets already exist but write to `out/`, which is not versioned (`tools/ambient-sheet.mjs`, `tools/lens-sheet.mjs`, `tools/lens-filters-sheet.mjs`).

| Version | Phase | What is missing |
| --- | --- | --- |
| v0.2.9 | S10 | **The liquid's options**: the *Liquid* section's *Surface*, *Thickness* and *Surface tension*, and the smooth surface against the standard one. The smooth surface's whole effect is a difference of a few hundredths of a millimetre on a pool of 2 mm particles (and a film that the standard one loses), which a render at the size of a sheet cannot show; it is measured instead (`engine/crates/rt-phys/tests/liquid_smooth.rs`: roughness, volume, the one-particle film). The section itself was not captured: `tools/s7-check.mjs` has no case for it yet. |
| v0.2.8 | Y13 | **Rendering across computers**: Settings ▸ Render engine ▸ *Render across computers* with its two rows (the helper's switch, address and pairing code; the paired helpers with *Check* and *Forget*, the pair form and the report of the last shared render): the rows exist only in the desktop window, which the capture tools do not drive, and need a second computer to show a pair. |
| v0.2.7 | Y11 | **3D mouse**: Settings ▸ Preferences ▸ Input with its *Connect 3D mouse* row showing a connected device, the sensitivities and the buttons (it needs a real SpaceMouse: none was available, and the capture tools have no WebHID). |; | v0.2.7 | Y12 | **Live links**: the inspector's *Live link* section (a linked model with *Auto-update* and *Update now*, the models that arrived with *Replace <model> and link*, the switch, the pairing file and *Pair again*) and Blender's *Properties ▸ Scene ▸ Repackshot Link* panel: the section exists only in the desktop window, which the capture tools do not drive with a launcher and a modelling program. |.
| v0.2.7 | Y8 | **Placing a texture by dragging**: the viewport in the mode with its chip ("Placing Colour of ... · drag moves, Shift+drag or wheel scales, Ctrl+drag turns") over a part, and the inspector's offset, repeat and rotation after a drag (the capture tools do not drive a drag on a part). |
| v0.2.7 | Y4 | The **export sheet** of *Export ▸ USDZ (AR)…* (the parts, the look, the texture size, the floor and the list of what the file leaves out), and a model open in AR on a phone: the capture tools do not open the sheet, and no device is at hand. |
| v0.2.6 | Y7 | The **cost line** of the import sheet's CAD quality ("≈ 1.2 M triangles · ≈ 41 MB · about 14 s"): one line of text under the chord and angle fields, which needs a STEP file read in the browser (the capture tools do not drive a file drop). |
| v0.2.6 | U8 | The three rows the phase turned on: **Automatic recovery** (the copies are invisible until a close with unsaved changes; the recovery question could be captured with a seeded storage), **access letters** (a menu with its letters underlined and the application menu's word beside the mark — a capture needs the setting on) and **changing shortcuts** (the list with a shortcut being changed, and a conflict's *Swap*). |
| v0.1.29 | I4 | **Faces of a 3DM**: a Rhino brep's faces selected one by one with *Faces*, and *Separate parts ▸ By CAD face* on a 3DM; and the sheet's note on **vertex colours**. |
| v0.2.5 | P11 | **The native engine chosen in the Android app**: *Settings ▸ Render engine ▸ Engine ▸ Native* on a tablet, and the reason when the app's engine does not answer (there is no tablet here). |
| v0.2.4 | P12 | **Windows on ARM**: the ARM64 package on a Snapdragon laptop, its meter reading *Native · NEON* (there is no ARM computer here). |
| v0.1.29 | P7 | The **Linux package** (`.deb`): it has no window of its own; the application, the menu entry and the icon are those of the portable. |
| v0.1.29 | P9 | The **Android app on a device**: the system's file picker and the toast of a file saved to Downloads (the capture is the interface at a tablet's size in Chromium). |
| v0.1.29 | P8 | **repackshot-cli** and its **MCP server**: a terminal and an assistant's conversation, not the interface (`docs/CLI.md`). |
| v0.1.27 | — | The update window's **What changed**, **Skip this version** and the **install followed in the window** (progress, *Cancel the update*, *Restart now*, a failure with *Try again*): as with the window itself (v0.1.26), it shows only when the releases feed reports a newer version, which the screenshot tools cannot arrange on demand. |
| v0.1.26 | — | The **update window at startup** (*Install and restart*, *Release notes*, *Later*): it shows only when the releases feed reports a newer version than the one running, which the screenshot tools cannot arrange on demand. |
| v0.1.25 | — | The **Open project** button in the empty viewport, and a project file opened at startup (a desktop behaviour: the launcher hands the file to the page, which asks for it on load, so there is nothing new to show on the page itself). |
| v0.1.24 | — | The **API presets** (Google Gemini, xAI Grok Imagine) in *Settings ▸ AI*, the **Test connection** button and its result line, and the **Partial** marker of a stopped render in the results viewer: the UI exists, but the existing AI screenshots predate them. |
| v0.1.16 | N1 | The **fade to black or white** in the viewport and in a rendered frame, a part that **fades** (translucent in *Fast*, with its coverage in *Full*), the **pivot** of a spin and the **sun arc**: `tools/video-check.mjs` checks the viewport's fade but does not capture it. There is no frame of the video either, nor MP4, which the tests' Chromium does not encode. |
| v0.1.15 | K1 | The seven new rows of the **Interior Doctor** with the Interior type (scale and units, opening for the sun and sky, window glass, lens too wide, eye height, near clipping, wall normals). `tools/scene-type-check.mjs` checks them but only leaves `scene-type-interior.png`, which shows the control and the recipes. |
| v0.1.14 | Q1 | The timeline's **Section** move (shifts the plane along its normal) and the two palette actions. The two screenshots are of the inspector and the viewport. |
| v0.1.14 | L5 | **IES lights**: there is the inspector with the polar plot and the viewport in Full, but a render is missing that shows what the profile does compared with an ordinary spot of the same level (in *Fast* the profile is approximated with a spot, in *Full* and in the render the whole file is used). |
| v0.1.13 | E10 | **Adaptive sampling**: there is the render window's “Noise” field and the meter (“Adaptive · min–max samples”), but no image of the distribution of samples in 8 × 8 blocks or of the comparison, at equal time, with uniform sampling. |
| v0.1.11 | S4b | **Dust that shines against the light**, **rain without dots** and cheaper particles. The ambient screenshots are from S4a (the chooser and the snow in *Fast*); the sheet of presets under two lights (`tools/ambient-sheet.mjs`) writes to `out/`. |
| v0.1.10 | M2b | **Image textures, mapping and labels in *Full* and in renders**: `textures-fast.png` is the *Fast* viewport; the same scene in *Full* is missing (with the mipmaps, the normal map's relief and the label with its paper). |
| v0.1.7 | E6 | **Wood** with rings, pores and knots (except those of `m3b-wood.png` and `m3d-wood-fast.png`), thread-by-thread **fabric** (except the three of `m3e-fabric-fast.png`) and **edge bevel** in *Full*. The **fabric with the *Fabric* node** (M3c) has no screenshot either. |
| v0.1.7 | E9 | Rough materials that no longer lose light (E9a), **scattering media** (milk, wax, soap, juices; E9b) and **chromatic dispersion** of glass with the Abbe number (E9c). The glass inspector's new fields (*Internal scattering*, *Abbe number*) and the nine new materials are not there either. |
| v0.1.7 | O2 | **Traced lens**: there is the inspector and the lens cross-section, but not what the lens does to the image (bokeh, distortion, vignetting, swirl) rendered by the engine with each character; that sheet (`tools/lens-sheet.mjs`) writes to `out/`. |
| v0.1.7 | O3a | **Effect filters in the engine** (diffusion, glow, net, star, streaks): `lens-filters.png` is the inspector; the effect on an image is missing (`tools/lens-filters-sheet.mjs` writes to `out/`). |
| v0.1.7 | L6, E9 | The **88 setup thumbnails** redone with this version's engine: they are seen in the background of many screenshots, but `sets-catalogue.png` shows only the *Sets* style and none shows the whole catalogue. |
| v0.1.7 | B1 | The **`.repack`** extension and the **AI attempts counted** in the queue row (“AI · tile 2 of 4 · attempt 2 of 4”). |
| v0.1.6 | E12 | **Per-point light choice** (an engine change with no interface): a scene with several lights, before and after. |
| v0.1.6 | L6 | The **Gradient** background (its chooser peeks out in `section-fast.png`, but not its effect) and the sets applied one by one: there is only the catalogue and one set (`sets-catalogue.png`). |
| v0.1.6 | E11 | The effect of **pixel filters and extra samples on edges** on an image (from *None* to *Fine + edges ×4*); there is the Settings block and the meter. |
| v0.1.6 | S2 | The **Simulation** clip that each falling body leaves on the timeline. |
| v0.1.6 | M2a | The import sheet's **Textures** section. |
| v0.1.5 | U10 | The Windows installer page with the AI runtime: the installer cannot be run in this environment. |
| v0.1.4 | X3c | The **first real AI image** on a graphics card: there is no GPU, and the `ai-*` screenshots use the synthetic test service. |
| v0.1.4 | E5c | The **own physical sky** and the *Model ▸ Physical · Classic* chooser: the `engine-e5-sky-*` ones are of the previous sky (E5, v0.1.2) and have not been redone. |
| v0.1.2 | P3c | The **Windows own window** (WebView2) with its title bar, its icon and the save question on closing: it has never been captured on a real Windows machine. |
| v0.1.2 | E5 | The **Environment** inspector (*Sky*, *Plane*, *HDRI file*, background image with *Load HDRI…* and *Load image…*): the `engine-e5-*` ones are engine renders, not the interface (the lower part of Environment, the background, peeks out in `section-fast.png` and `section-full.png`). |
| v0.1.2 | P3a | *Full · sharing with Render* in the meter and the *While a render runs* setting. |
| v0.1.0 | I3 | The **import sheet** (detected units and axis) and the rest of the importers: OBJ, STL, glTF and GLB, FBX, 3DM, 3MF, PLY, DAE and USD. Only STEP is there. |
| v0.1.0 | E3 | The **tone curves** (linear, ACES, filmic, AgX and standard) compared on the same image. |
| v0.1.0 | U3 | Duplicate, link, group, linear and circular patterns, and the part context menu. |
| v0.1.0 | U2 | Saving and opening a project and the question about unsaved changes. |
| v0.1.0 | P2 | The **Windows installer** and its AI models step: it cannot be run here. |

---

## Orphans

Screenshots that are not a feature in themselves: a pixel diagnostic or a reference from another program. They are not in “By version” or in “By feature”. The contact sheets and strips that do show a feature (`explode-types.png`, `physics-drop-strip.png`, `m3b-graphs.png` and the `engine-e5b1-*` pairs) stay in their version.

<a id="c-textures-reference"></a><img src="ui/textures-reference.png" width="480" alt="Reference render of the same test cube made with three.js's GLTFLoader and MeshStandardMaterial, to compare with textures-fast.png (M2a, v0.1.6). It is not a Repackshot screen."><br>
`textures-reference.png` · `14cf9bc` · v0.1.6 · Reference render of the same test cube made with three.js's GLTFLoader and MeshStandardMaterial, to compare with `textures-fast.png` (M2a, v0.1.6). It is not a Repackshot screen.

<a id="c-engine-e5b1-bottle-glints-4x"></a><img src="ui/engine-e5b1-bottle-glints-4x.png" width="480" alt="Three stacked crops of the bottle's base at 4× (before, after and after with denoise) to see the stray glints of the caustics (E5b-1, v0.1.5). It is a pixel diagnostic, not an image to show."><br>
`engine-e5b1-bottle-glints-4x.png` · `a75eec7` · v0.1.5 · Three stacked crops of the bottle's base at 4× (before, after and after with denoise) to see the stray glints of the caustics (E5b-1, v0.1.5). It is a pixel diagnostic, not an image to show.

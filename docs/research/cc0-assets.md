# Free assets that can be preloaded: licences, sources and what ships

Owner's request (2026-12-02): *find HDRIs, backgrounds and scenes that can be
preloaded in the app, for free, under a licence that allows commercial use,
including inside the app*. This document is the answer: what the licences
really allow, which sources pass, which are ruled out and why, what is shipped
now (eight HDRIs, `public/hdris/`), and what is worth adding next.

Verified on 2026-12-02 against each source's own licence page (quoted below).
Licences change: check the quote, not this summary, before adding a file.

## 1. The test an asset must pass

The app is one product distributed as a package. Putting a file inside it is
**redistribution**, and the package is offered to anyone (the app's own licence,
PolyForm Noncommercial 1.0.0, restricts the *app*, not the third-party files
inside it). So a preloaded asset needs a licence that allows, at the same time:

1. **commercial use** of the result — the person rendering a product shot may
   sell it, and the person may use the app for that;
2. **redistribution of the file itself**, unmodified, inside a product;
3. no obligation that the project cannot meet (an attribution screen is
   possible; a share-alike requirement on our files is not).

| Licence | Commercial | Bundle the file | Verdict |
| --- | --- | --- | --- |
| **CC0 1.0** | yes | yes | **the one that passes**, and the only one the tests accept |
| CC BY 4.0 | yes | yes, with attribution | possible (an attribution line in *About*); not used yet |
| CC BY-ND 4.0 | yes | yes, unmodified and credited | possible but brittle (no derivative, no resized copy); not used |
| CC BY-NC, CC BY-SA | no / copyleft | — | out: incompatible with the app's licence (working rule 8) |
| "Royalty-free, free for commercial use" (stock, marketplace freebies) | yes | **usually no** | out: their terms forbid redistribution/bundling |
| "Editorial use only" | no | — | out |

The test is mechanical: `tests/hdris.test.ts` fails if an entry's licence is
not in `ASSET_LICENCES` (`src/data/hdris.ts`), or if it has no source and no
author. Adding a new source means adding its licence there on purpose.

## 2. Sources that pass

### Poly Haven — CC0, the workhorse

`https://polyhaven.com/license`, quoted:

> You can use our assets for any purpose, including commercial work. You do not
> need to give credit or attribution… You can redistribute them, share them
> around, include them when sharing your own work, **or even in a product you
> sell.**

Everything in the catalogue is CC0: HDRIs (1 000 listed by the API,
`api.polyhaven.com/assets?t=hdris`), textures (874), 3D models (522, 85 of them
furniture) and **backplates** (208 HDRIs that come with 10–30 photographed
backgrounds each).

Two things to know:

- **Their gallery renders are not CC0.** The terms exclude "asset example
  renders" from the CC0 grant, so a thumbnail must be made from the asset
  itself, never downloaded from their site. The tool does exactly that (decode
  the HDR, tone map, 2:1 crop).
- Their public API is for metadata; the files come from `dl.polyhaven.org`.
  Downloading in a tool (not in the app at run time) is what we do.

### ambientCG — CC0, materials and props

`https://ambientcg.com/license`, quoted:

> All ambientCG assets are provided under the Creative Commons CC0 1.0
> Universal License… You can include the **raw files in your project**, for
> example a video game.

2 047 materials (PBR sets: colour, normal, roughness, displacement, 1K to 8K,
JPG or PNG), plus decals, atlases and some models. This is the source for
backdrop surfaces (seamless paper, plaster, concrete, fabric, wood) and for
the floor of a set.

### Kenney — CC0, blockout furniture

`https://kenney.nl/assets/furniture-kit` says "3D Furniture Kit **CC0
License**, 140 assets". Low-poly game props: useful to furnish a room quickly,
not to stand next to a product shot. Nothing from Kenney is shipped yet.

### Ruled out by the roadmap

**Quaternius** (CC0) and **3D Warehouse**: `ROADMAP.md` K7 excludes them by an
owner decision. Nothing from either is used.

## 3. Sources that do not pass (and why)

These are the ones that come up first in a search, so the reason is recorded:

- **HDRMAPS freebies** — the page says "100% Free HDRIs… You can use them for
  private and commercial projects", which sounds right, but
  `https://hdrmaps.com/terms-of-use/` §4 forbids precisely what we need:

  > You may not: Sub-license, re-sell, repackage, rent, lend, give, assign,
  > donate or otherwise redistribute the image(s)… This includes **bundling
  > the image(s) with a 3D scene, 3D model or map** intended for a resale,
  > license or other distribution.

  So: usable to light a personal render, not to ship inside the app.
- **NoEmotion HDRs** — their FAQ says the files are free "for both personal
  and commercial work" under **CC BY-ND 4.0**: attribution, no derivatives
  (no resized copy), and a site that is HTTP-only. Legally close to usable,
  practically fragile; not used.
- **HDRI Skies** — the catalogue is paid (10 € each); the free section was not
  verified. Not used.
- **Pixabay / Unsplash / Pexels** (photographic backdrops) — royalty-free for
  commercial use, but Pixabay's licence summary says "You cannot sell or
  distribute Content… on a Standalone basis… where no creative effort has been
  applied", and the other two have the same shape of clause. Shipping the
  photographs as app content is at best ambiguous; not used.
- **Sketchfab / OpenGameArt** — the licence is per asset (CC0 mixed with CC BY,
  CC BY-SA and "editorial"); nothing is added without checking each file.
- **Commercial renderers' libraries** (KeyShot's and the like) — excluded by
  the clean-room rule, not by their licence.

## 4. What ships now

Eight Poly Haven HDRIs, `public/hdris/`, **26.5 MB**, every one CC0:

| Key | Poly Haven | Resolution | What it is for |
| --- | --- | --- | --- |
| `HARD_STUDIO` | Studio Small 03 | 2k | small hard sources, crisp highlights: metal, jewellery |
| `SOFT_STUDIO` | Studio Small 08 | 2k | big soft sources, low contrast: glass, cosmetics |
| `DAYLIGHT_STUDIO` | Brown Photostudio 02 | 2k | white room with a window: the everyday product shot |
| `LOFT_STUDIO` | Photo Studio Loft Hall | 1k | a lived-in studio with window light |
| `WINDOW_HALL` | Studio Country Hall | 1k | tall windows, soft side light |
| `ROOM` | Lebombo | 1k | an empty daylight room: furniture and interiors |
| `DAYLIGHT_SKY` | Kloofendal 48d Partly Cloudy | 1k | midday sky |
| `SUNSET_SKY` | Belfast Sunset | 1k | low warm sun |

Why this mix and these sizes:

- **2k only where reflections read.** The engine decodes up to 4096 × 2048 in
  `f32` (about 100 MB per worker, `ROADMAP.md` E5), and 2k is 25 MB per worker.
  The three studios are what a chrome logo reflects; a sky mostly fills the
  frame, where 1k is smooth enough, and costs 1.4 MB instead of 6 MB.
- **A budget, not a catalogue.** Every byte is installed on the person's
  machine (the portable builds are 9–11 MB today). The test caps the library at
  64 MB so an accidental 8k file cannot slip in.
- **CC0 with provenance.** `src/data/hdris.json` records, per file: Poly Haven
  id, authors and role, source URL, resolution, bytes, Poly Haven's `md5` and
  the `sha256` of the committed file. `--check` verifies them offline.

How it is reached: *Environment ▸ Type ▸ HDRI file* shows the library as a
three-column strip of previews; a click reads the bytes and goes through the
same reader as *Load HDRI…* (`src/io/hdri.ts`), so it is one undoable step,
it saves in the project and the engine gets the same `BMAP`. The note under the
strip says the licence, and each preview's tooltip names the author.

## 5. What to add next, in order of value

1. **Backdrops from the backplates** (208 HDRIs, Poly Haven, CC0). Each HDRI
   has 10–30 photographs of the same spot, at full resolution (10–15 MB each,
   no smaller size offered). They are what *Background image* really wants: a
   photo with real bokeh and a real floor behind the product. Work needed:
   downscale to ~2048 px wide (≈300–500 KB) in the tool, and decide the yaw.
   **The API publishes no angle per plate**, so either the person aligns the
   panorama by hand (*Environment ▸ Rotation*, which already exists) or the
   tool measures the yaw by matching the plate against perspective renders of
   the panorama — a black-box measurement we can do offline, one value per
   plate. Recommended: start with one studio (e.g. `brown_photostudio_02`,
   20 plates) and measure.
2. **Backdrop surfaces** (ambientCG, CC0): 1K JPG PBR sets of seamless paper,
   plaster, concrete and fabric for *backdrop* and *floor* primitives, ~2–5 MB
   per material. Ties into L6/L7 (sets and floors) rather than into the
   environment.
3. **Furniture and props** (Poly Haven models, CC0; 85 furniture): GLB, on
   demand rather than in the package, as K7 already plans for interiors.
4. **A sky pack** (Poly Haven pure skies, CC0): 1k each ≈ 1.3 MB, so six more
   skies is 8 MB. Worth it before any other expansion: skies are the cheapest
   variety and the most used background.

## 6. Engine and file constraints (E5)

- Radiance **`.hdr` (RGBE)**, flat or run-length coded, and scanline
  **OpenEXR** (none, RLE, ZIPS, ZIP). PIZ, PXR24, B44, DWA, tiled and deep
  EXRs are rejected by name.
- Equirectangular, three.js convention, with rotation and intensity; 2D
  importance sampling.
- At most **4096 × 2048**; wider files are halved on read.
- Background images are decoded by the browser (PNG, JPEG, WebP) to 8-bit
  RGBA: that is the path for a backplate.
- The preview keeps at most 2048 px wide.

## 7. Reproducing this document

- Licence pages quoted: `polyhaven.com/license`, `ambientcg.com/license`,
  `hdrmaps.com/terms-of-use`, `noemotionhdrs.net`, `pixabay.com/service/license-summary`,
  `kenney.nl/assets/furniture-kit`.
- Catalogue sizes: Poly Haven `api.polyhaven.com/assets?t=hdris|textures|models`
  (the API stops at 1 000 HDRIs) and `ambientcg.com/api/v2/full_json`
  (`numberOfResults`).
- The files: `node tools/assets/hdris.mjs` (see `public/hdris/README.md`).

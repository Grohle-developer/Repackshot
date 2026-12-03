# public/hdris: the preloaded HDRI library

Eight equirectangular panoramas that ship with the app, so *Environment ▸ HDRI*
is useful without importing a file. All of them are Poly Haven photographs
under **CC0 1.0** (public-domain dedication): they can be used for anything,
**commercial work included**, and redistributed — inside this app or in any
other product, sold or not — with no attribution required.

| File | Poly Haven | Resolution | Licence |
| --- | --- | --- | --- |
| `hard-studio.hdr` | [Studio Small 03](https://polyhaven.com/a/studio_small_03) | 2k (2048 × 1024) | CC0 1.0 |
| `soft-studio.hdr` | [Studio Small 08](https://polyhaven.com/a/studio_small_08) | 2k | CC0 1.0 |
| `daylight-studio.hdr` | [Brown Photostudio 02](https://polyhaven.com/a/brown_photostudio_02) | 2k | CC0 1.0 |
| `loft-studio.hdr` | [Photo Studio Loft Hall](https://polyhaven.com/a/photo_studio_loft_hall) | 1k (1024 × 512) | CC0 1.0 |
| `window-hall.hdr` | [Studio Country Hall](https://polyhaven.com/a/studio_country_hall) | 1k | CC0 1.0 |
| `room.hdr` | [Lebombo](https://polyhaven.com/a/lebombo) | 1k | CC0 1.0 |
| `daylight-sky.hdr` | [Kloofendal 48d Partly Cloudy](https://polyhaven.com/a/kloofendal_48d_partly_cloudy_puresky) | 1k | CC0 1.0 |
| `sunset-sky.hdr` | [Belfast Sunset](https://polyhaven.com/a/belfast_sunset_puresky) | 1k | CC0 1.0 |

Each `.png` next to a file is a 2:1 preview made **from the HDR pixels** by the
tool (decode, tone map, crop to the horizon band): Poly Haven's own gallery
renders are *not* CC0, so none is committed.

`src/data/hdris.json` is the index: authors, source URL, resolution, bytes,
Poly Haven's `md5` and the `sha256` of the file as committed. It is generated,
never edited by hand.

## Regenerating and checking

```bash
node tools/assets/hdris.mjs            # downloads what is missing and writes the index and the previews
node tools/assets/hdris.mjs --thumbs   # only the previews (from the files already here)
node tools/assets/hdris.mjs --force    # downloads everything again
node tools/assets/hdris.mjs --check    # verifies the committed files against the index; no network
```

`tests/hdris.test.ts` runs on every `npm run qa`: it checks the licence and the
source of every entry, the two hashes, that the engine's own reader
(`src/io/hdri.ts`) accepts each file, and that each preview is a 256 × 128 PNG.

## Adding one

1. Add `{ key, asset, resolution }` to `ASSETS` in `tools/assets/hdris.mjs`
   (`asset` is the Poly Haven id; `1k` for something that mostly fills the frame,
   `2k` where reflections read).
2. Add its label (`en`/`es`) to `LABELS` in `src/data/hdris.ts`.
3. `node tools/assets/hdris.mjs`, then `npx vitest run tests/hdris.test.ts`.

The engine reads Radiance `.hdr` and scanline OpenEXR (none, RLE, ZIPS, ZIP),
equirectangular, up to 4096 × 2048. Keep the library under the size the test
allows (64 MB): every byte here is installed on the person's machine.

## Licence

The panorama files and their previews are **CC0 1.0**; the app's own licence
(PolyForm Noncommercial 1.0.0) does not extend to them, and nothing here
restricts their commercial use. The sources and the licences that were ruled
out are in `docs/research/cc0-assets.md`.

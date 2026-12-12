// The AR exports, end to end (phase Y4): decode the project's texture images, bake the scene (core/ar-export.ts), encode
// the maps as PNG and write the file (io/ar-usd.ts for USDZ, io/ar-gltf.ts for GLB). The interface (ui/commands.ts) asks
// where to save it.

import { buildArScene, type ArFormat, type ArHooks, type ArOptions, type ArResult } from '../core/ar-export';
import type { ArImage } from '../core/ar-bake';
import type { ProjectState } from '../core/store';
import { encodePng } from './image';
import { writeGlb } from './ar-gltf';
import { writeUsdz } from './ar-usd';
import { decodeTexturePixels } from './texture-pixels';

/** The extension and MIME type of each format. */
export const AR_FILE: Readonly<Record<ArFormat, { ext: string; mime: string }>> = {
  USDZ: { ext: 'usdz', mime: 'model/vnd.usdz+zip' },
  GLB: { ext: 'glb', mime: 'model/gltf-binary' },
};

/** A file name from a product's name: letters and digits, the rest `-`. */
export function arFileBase(name: string): string {
  const s = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return s || 'product';
}

/** Bakes and writes the scene of the options. Throws when there is nothing to export. */
export async function exportAr(state: ProjectState, opts: ArOptions, hooks: ArHooks = {}): Promise<ArResult> {
  // The images the textures and graphs read: their pixels, decoded once.
  await decodeTexturePixels(state);
  const scene = await buildArScene(state, opts, hooks);
  if (scene.prims.length === 0) throw new Error('nothing to export');
  // Every map, encoded once (the writers are synchronous).
  const encoded = new Map<ArImage, Uint8Array>();
  for (const m of scene.materials) {
    for (const img of [m.color, m.orm, m.normal, m.emission]) {
      if (img && !encoded.has(img)) {
        encoded.set(img, await encodePng({ width: img.width, height: img.height, data: img.rgba }));
        if (hooks.tick) await hooks.tick();
      }
    }
  }
  const png = (img: ArImage): Uint8Array => encoded.get(img)!;
  const bytes = opts.format === 'USDZ' ? writeUsdz(scene, png) : writeGlb(scene, png);
  const { ext, mime } = AR_FILE[opts.format];
  return {
    blob: new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mime }),
    fileName: `${arFileBase(scene.name)}.${ext}`,
    notes: scene.notes,
    parts: scene.prims.length,
    triangles: scene.prims.reduce((n, p) => n + p.indices.length / 3, 0),
  };
}

// The gobo pictures (L11): the catalogue's masks (public/assets/gobo, 1024 x 1024 8-bit grey PNGs written by
// tools/assets/gobos.mjs) read once into the image registry under `gobo:<id>`, halved to 512 x 512 by the exact 2 x 2
// average of core/aperture.ts (the same bytes in every browser and in Node, a quarter of the memory; the engine makes its
// own mipmaps), and the person's own images, which are texture files like any (core/texture-images.ts) whose pixels the
// page decodes (io/texture-pixels.ts) and the RSB writer turns to grey.

import { halve } from '../core/aperture';
import { registerImage, getImage, type ImageRef } from '../core/images';
import { goboFile, goboImagesOf } from '../core/light-shaping';
import { registerTextureImage } from '../core/texture-images';
import type { ProjectState } from '../core/store';
import { decodeGreyPng } from './aperture';

/** Side the catalogue's pictures are kept at. */
export const GOBO_SIDE = 512;

const pending = new Map<string, Promise<boolean>>();
const listeners = new Set<() => void>();

/** Called when a catalogue picture has been read; returns the unsubscribe function. */
export function onGoboLoaded(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Grey pixels as the registry keeps them: straight RGBA with the grey in all three colours. */
function greyToRgba(grey: Uint8Array): Uint8Array {
  const out = new Uint8Array(grey.length * 4);
  for (let i = 0; i < grey.length; i++) out.set([grey[i], grey[i], grey[i], 255], 4 * i);
  return out;
}

/** Reads catalogue gobo `id` (once); true when it is there. */
export function loadGoboAsset(id: string, fetcher: (url: string) => Promise<Response> = (u) => fetch(u)): Promise<boolean> {
  if (getImage(`gobo:${id}`)) return Promise.resolve(true);
  const known = pending.get(id);
  if (known) return known;
  const base = typeof import.meta.env?.BASE_URL === 'string' ? import.meta.env.BASE_URL : '/';
  const job = (async () => {
    try {
      const res = await fetcher(`${base}assets/gobo/${goboFile(id)}`);
      if (!res.ok) throw new Error(`${res.status}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      const { width, height, pixels } = await decodeGreyPng(bytes);
      const half = width === GOBO_SIDE * 2 && height === GOBO_SIDE * 2;
      const grey = half ? halve(pixels, width) : pixels;
      const side = half ? GOBO_SIDE : width;
      registerImage(`gobo:${id}`, goboFile(id), { format: 'PNG', bytes, width: side, height: side, channels: 1, rgba8: greyToRgba(grey) });
      for (const fn of listeners) fn();
      return true;
    } catch (err) {
      console.warn(`gobo ${id}:`, err);
      pending.delete(id);
      return false;
    }
  })();
  pending.set(id, job);
  return job;
}

/** Reads every catalogue gobo the lights of a project use (a project opened, a light edited): the render waits for none. */
export function loadLightGobos(state: Pick<ProjectState, 'studio'>): void {
  for (const g of goboImagesOf(state.studio.lights)) if (g.asset) void loadGoboAsset(g.asset);
}

/** A file the person chose as a gobo: registered like a texture (it is embedded in the project like one); throws a TextureImageError. */
export async function importGoboFile(file: File): Promise<ImageRef> {
  return registerTextureImage(file.name, new Uint8Array(await file.arrayBuffer()));
}

// G20: what the shader of the denoiser's guides (wgsl-guides.ts) needs beside the scene's records: what each part does to a ray that
// goes through glass, whose the drops and the motes are, and the features of the scene it is compiled with. Pure numbers.

import { GUIDE_GLASS_BIT } from '../pass-planes';
import { NO_INSTANCE, type FxOwners } from './effects';
import type { GpuFeatures, GpuScene } from './scene';

const f = Math.fround;
/** bsdf.rs `NARROW_ALPHA`: up to this width (the roughness squared) a lobe is as good as a mirror's. */
const NARROW_ALPHA = f(0.0225);
const narrow = (roughness: number): boolean => f(f(roughness) * f(roughness)) <= NARROW_ALPHA;
const [GLASS, EMISSIVE, THIN] = [1, 2, 2];

/** What a surface does to a ray of the guides (guide.rs `delta_of`): 0 it ends there, 1 clear glass, 2 a thin clear wall, 3 a polished metal. */
export function deltaOf(m: GpuScene['materials'][number]): 0 | 1 | 2 | 3 {
  if (m.kind === EMISSIVE || m.opacity < 1 || !narrow(m.roughness)) return 0;
  const glass = m.kind === GLASS;
  if (m.transmission >= 1 && (glass || m.metallic <= 0) && (m.coat <= 0 || narrow(m.coatRoughness))) return (m.flags & THIN) !== 0 ? 2 : 1;
  return !glass && m.metallic >= 1 && m.transmission <= 0 && m.coat <= 0 ? 3 : 0;
}

/**
 * Whose each drop and each mote is (`Scene::pass_instance`), as the shader's `ownerOf` reads it, or null when there are none:
 *   the record of the drops' mesh (-1: none), its caps, the triangles of a cap and of a drop in the air, how many owners, and their records (-1: none);
 *   the record of the motes' mesh, the triangles of a mote, how many owners, and their records.
 * `first`: the record of the first instance.
 */
export function ownersTable(owners: FxOwners | null | undefined, plan: { caps: number; motes: number } | undefined, first: number): Float32Array<ArrayBuffer> | null {
  const caps = plan && plan.caps >= 0 ? (owners?.caps ?? null) : null;
  const motes = plan && plan.motes >= 0 ? (owners?.motes ?? null) : null;
  if (!plan || (!caps && !motes)) return null;
  const out: number[] = caps ? [plan.caps + first, caps.caps, Math.max(1, caps.capTriangles), Math.max(1, caps.sphereTriangles), caps.owners.length] : [-1, 0, 1, 1, 0];
  for (const o of caps?.owners ?? []) out.push(o === NO_INSTANCE ? -1 : o + first);
  out.push(...(motes ? [plan.motes + first, Math.max(1, motes.triangles), motes.owners.length] : [-1, 1, 0]));
  for (const o of motes?.owners ?? []) out.push(o + first);
  return Float32Array.from(out);
}

/** The features of a scene that change what a ray of the guides meets, or its colour: the rest is light, which they do not look at. */
export const GUIDE_FEATURES = ['SHAPES', 'TEXTURES', 'PASSABLE', 'GLASS', 'PROGRAMS', 'PATTERNS', 'WOVEN', 'IES', 'HIDDEN', 'PANORAMA', 'LENS', 'PANE', 'SECTION', 'WEATHER', 'CATCHER', 'EFFECTS', 'MOTION', 'INSTANCED', 'STRANDS'] as const satisfies readonly (keyof GpuFeatures)[];

/** The most samples of the camera rays the guides' colour is the mean of: from there on the picture's own edges move by less than a level of its 8 bits. */
export const GUIDE_SAMPLES = 64;

/** The bit of `Step.mask` that asks for the guides through glass (E15). */
export const guideMask = (glass: boolean): number => (glass ? GUIDE_GLASS_BIT : 0);

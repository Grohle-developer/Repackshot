// The scene of an environment thumbnail (W2, tools/env-thumbs.mjs): a chrome ball and a grey ball on the floor, no lights, lit
// only by the recipe's panorama, rendered by the native `rt`. The chrome ball shows what the environment looks like (the
// shapes of its lights, the sky); the grey ball shows what it does to a diffuse surface. Built with the application's own
// code, so a thumbnail is what the person gets when they pick the recipe.

import { cameraBasis } from '../src/core/camera';
import { DENOISE_IMAGE } from '../src/core/caustics';
import { buildEnvironment, incidentExposure, THUMB_ENV_WIDTH } from '../src/core/env-recipes';
import { recipeFileName } from '../src/core/env-library';
import { instanceFromPreset, type MaterialInstance } from '../src/core/materials';
import { ensurePrimitiveMesh, normalizeParams } from '../src/core/primitives';
import type { ModelPayload, SceneNode } from '../src/core/scene';
import { createInitialState, reduce, type Action, type ProjectState } from '../src/core/store';
import type { EnvRecipe } from '../src/data/environments';
import { CAMERA_AZIMUTH_DEG, CAMERA_ELEVATION_DEG } from '../src/data/light-setups';
import { encodeHdr, loadHdri } from '../src/io/hdri';
import { projectScene, writeRsb, type SceneView } from '../src/io/rsb';

/** How an environment thumbnail is rendered: square, 128 samples, denoised, a fixed seed. */
export const ENV_THUMB = { width: 256, height: 256, spp: 128, seed: 1 } as const;

function material(id: string, preset: string, params: Record<string, unknown> = {}): MaterialInstance {
  const m = instanceFromPreset(id, preset, 120)!;
  return { ...m, params: { ...m.params, ...params }, edited: Object.keys(params).length > 0 };
}

function ball(id: string, name: string, position: [number, number, number]): SceneNode {
  const mesh = ensurePrimitiveMesh(`env-thumb-${id}`, { kind: 'SPHERE', params: normalizeParams('SPHERE', { radius: 30, segments: 96 }) }).ref;
  return { id, name, kind: 'PART', parent: null, children: [], transform: { position, rotation: [0, 0, 0], scale: [1, 1, 1] }, visible: true, locked: false, mesh, material: `m_${id}`, smooth: true, key: id };
}

/** The balls: a chrome one and an 18% grey matte one, side by side across the reference view. */
function ballsPayload(): ModelPayload {
  const { right } = cameraBasis(CAMERA_AZIMUTH_DEG, CAMERA_ELEVATION_DEG);
  const at = (k: number): [number, number, number] => [right[0] * 34 * k, right[1] * 34 * k, 30];
  const nodes = { grey: ball('grey', 'Grey ball', at(-1)), chrome: ball('chrome', 'Chrome ball', at(1)) };
  const materials = { m_grey: material('m_grey', 'NYLON_SLS', { baseColor: [0.18, 0.18, 0.18, 1] }), m_chrome: material('m_chrome', 'CHROME') };
  return { nodes, roots: ['grey', 'chrome'], materials };
}

/** The project of a recipe's thumbnail: the balls, no lights, the recipe's panorama as the HDRI, exposed by an incident meter. */
export async function envThumbState(recipe: EnvRecipe, width: number = ENV_THUMB.width, height: number = ENV_THUMB.height): Promise<{ state: ProjectState; exposureEv: number; width: number }> {
  const map = buildEnvironment(recipe, THUMB_ENV_WIDTH);
  const ref = await loadHdri(recipeFileName(recipe.key), encodeHdr(map), `hdri:env-thumb-${recipe.key}`);
  const exposureEv = Math.round(incidentExposure(map) * 100) / 100;
  // The background is a fixed grey after the exposure, so it does not shout in a dusk room that is exposed up.
  const grey = 0.05 * 2 ** -exposureEv;
  let s = createInitialState();
  const acts: Action[] = [
    { type: 'scene/addModel', payload: ballsPayload(), replace: true },
    { type: 'render/set', patch: { width, height } },
    { type: 'studio/setPreset', key: 'GENERIC' },
    { type: 'env/set', patch: { kind: 'HDRI', hdri: ref, strength: 1, rotationDeg: 0, background: 'COLOR', color: [grey, grey, grey, 1], groundShadow: 0.6, groundReflection: 0.2 } },
    { type: 'image/set', patch: { exposureMode: 'MANUAL', exposureEv } },
  ];
  for (const a of acts) s = reduce(s, a);
  // Closer and lower than the preset's framing: the two balls fill the picture and the floor is a band under them.
  const cam = s.camera.cameras[s.camera.active];
  s = reduce(s, { type: 'camera/set', id: cam.id, patch: { distance: Math.round(cam.distance * 0.6), elevation: 12 } });
  s = { ...s, studio: { ...s.studio, lights: [] } };
  return { state: s, exposureEv, width: map.width };
}

/** The engine's view of a thumbnail's scene. */
export function envThumbView(width: number, height: number, spp: number): SceneView {
  return { width, height, maxSamples: spp, maxSeconds: 0, seed: ENV_THUMB.seed, denoise: DENOISE_IMAGE, caustics: { mode: 'AUTO', quality: 'MEDIUM' },
    // E14: the shipped thumbnails were rendered with the bounces counted as before the glass depth, which a new project has on.
    glassBounces: 0 };
}

/** The RSB of a recipe's thumbnail, as tools/env-thumbs.mjs renders it. */
export async function envThumbRsb(recipe: EnvRecipe, width: number = ENV_THUMB.width, height: number = ENV_THUMB.height, spp: number = ENV_THUMB.spp): Promise<{ rsb: Uint8Array; exposureEv: number }> {
  const { state, exposureEv } = await envThumbState(recipe, width, height);
  return { rsb: writeRsb(projectScene(state, envThumbView(width, height, spp)).scene), exposureEv };
}

// The pass files of the command line (phase E8): `--passes alpha,albedo,normal,depth,id,shadow,reflection,lightgroups`. The
// engine writes the planes (`rt --ai-inputs`, the RPP1 file) and the files are the application's own (io/passes.ts): the
// same names (`<image>_depth.exr`), the same numbers, EXR or 16-bit PNG. The albedo and the light groups have no file in the
// application's window; here they are EXR files of linear RGB (`<image>_albedo.exr`, `<image>_light1.exr`...). No DOM, no Node.

import { encodeExrPlanes } from '../io/image';
import { encodePassFiles } from '../io/passes';
import { exposureGain } from '../core/tonemap';
import { rgbWords16 } from '../core/linear-image';
import { parsePasses } from '../core/passes-file';
import { lightGroupsOf, lightPassKeys } from '../core/light-mix';
import { PASS_OUTPUT_KEYS, enginePasses, passFileNames, type LegendPart, type PassFormat, type PassOutputKey } from '../core/pass-files';
import { type LightPassKey, type PassKey } from '../core/passes';
import type { ProjectState } from '../core/store';
import { materialName } from '../core/material-name';
import { projectSceneOf } from './project-job';

/** What `--passes` asks for. */
export interface PassRequest {
  /** The application's pass files, in its order. */
  outputs: PassOutputKey[];
  /** The base colour, as an EXR. */
  albedo: boolean;
  /** One EXR per light group of the scene. */
  lightGroups: boolean;
  format: PassFormat;
}

/** The words of `--passes` and the pass each is (`id` is the part-id pass). */
export const PASS_WORDS: Readonly<Record<string, PassOutputKey | 'albedo' | 'lightgroups'>> = {
  alpha: 'alpha',
  depth: 'depth',
  normal: 'normal',
  id: 'partId',
  partid: 'partId',
  shadow: 'shadow',
  reflection: 'reflection',
  albedo: 'albedo',
  lightgroups: 'lightgroups',
};

/** `alpha,depth,...` to what it asks for (`all` is every pass); throws with the words there are. */
export function parsePassList(text: string, format: PassFormat = 'EXR'): PassRequest {
  const asked = new Set<PassOutputKey | 'albedo' | 'lightgroups'>();
  for (const raw of text.split(',')) {
    const word = raw.trim().toLowerCase();
    if (!word) continue;
    if (word === 'all') {
      for (const k of PASS_OUTPUT_KEYS) asked.add(k);
      asked.add('albedo');
      asked.add('lightgroups');
      continue;
    }
    const key = Object.hasOwn(PASS_WORDS, word) ? PASS_WORDS[word] : undefined;
    if (!key) throw new Error(`a pass is ${Object.keys(PASS_WORDS).filter((w) => w !== 'partid').join(', ')} or all (got "${raw.trim()}")`);
    asked.add(key);
  }
  if (asked.size === 0) throw new Error('--passes needs at least one pass');
  return { outputs: PASS_OUTPUT_KEYS.filter((k) => asked.has(k)), albedo: asked.has('albedo'), lightGroups: asked.has('lightgroups'), format };
}

/** Whether a request asks for nothing. */
export const noPasses = (r: PassRequest | undefined): boolean => !r || (r.outputs.length === 0 && !r.albedo && !r.lightGroups);

/** The engine's passes a request needs for a project (`RNDR.passes`): its own, the albedo, the planes of the light groups. */
export function enginePassKeys(r: PassRequest, project: ProjectState): PassKey[] {
  const keys: PassKey[] = [...enginePasses(r.outputs)];
  if (r.albedo) keys.push('albedo');
  if (r.lightGroups) keys.push(...lightPassKeys(lightGroupsOf(project)));
  return keys;
}

/** Who each id of the part-id pass is (the application's legend: main.ts `partLegendOf`). */
export function partLegendOf(project: ProjectState, camera?: string): LegendPart[] {
  const { ids } = projectSceneOf(project, { width: 16, height: 16, samples: 1, seconds: 0, ...(camera ? { camera } : {}) });
  return ids.instances.map((inst, i) => {
    const material = inst.material ? project.materials[inst.material] : undefined;
    return { id: i + 1, part: project.scene.nodes[inst.node]?.name ?? inst.node, material: material ? materialName(material) : null };
  });
}

/** One file of the passes of an image. */
export interface PassOut {
  name: string;
  bytes: Uint8Array;
}

const stemOf = (name: string): string => {
  const dot = name.lastIndexOf('.');
  const slash = Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\'));
  return dot > slash + 1 ? name.slice(0, dot) : name;
};

const bytesOf = async (blob: Blob): Promise<Uint8Array> => new Uint8Array(await blob.arrayBuffer());

/**
 * The files of the passes an engine render wrote (the RPP1 file of `rt --ai-inputs`): the application's own for its six,
 * the albedo and the light groups as EXR. `imageName` is the image they belong to (`Bottle_Camera 1_0001.png`).
 */
export async function passFilesOf(rpp: Uint8Array, r: PassRequest, project: ProjectState, o: { imageName: string; dpi: number; exposureEv: number; tonemap: number; camera?: string }): Promise<PassOut[]> {
  const buf = rpp.buffer.slice(rpp.byteOffset, rpp.byteOffset + rpp.byteLength) as ArrayBuffer;
  const { passes } = parsePasses(buf);
  const out: PassOut[] = [];
  if (r.outputs.length > 0) {
    const legend = r.outputs.includes('partId') ? partLegendOf(project, o.camera) : undefined;
    const files = await encodePassFiles(passes, { keys: r.outputs, format: r.format }, {
      imageName: o.imageName,
      dpi: o.dpi,
      ...(legend ? { legend } : {}),
      light: { gain: exposureGain(o.exposureEv), words: (rgb: Float32Array) => rgbWords16(rgb, o.exposureEv, o.tonemap) },
    });
    for (const f of files) out.push({ name: f.name, bytes: await bytesOf(f.blob) });
  }
  const { width, height } = passes;
  const rgb = (plane: Float32Array, gain: number) => (['R', 'G', 'B'] as const).map((name, c) => ({ name, data: Float32Array.from({ length: width * height }, (_, i) => plane[i * 3 + c] * gain) }));
  const stem = stemOf(o.imageName);
  if (r.albedo) {
    if (!passes.albedo) throw new Error('the engine returned no albedo pass');
    out.push({ name: `${stem}_albedo.exr`, bytes: encodeExrPlanes(width, height, rgb(passes.albedo, 1)) });
  }
  if (r.lightGroups) {
    const keys = lightPassKeys(lightGroupsOf(project));
    keys.forEach((key: LightPassKey, i) => {
      const plane = passes[key];
      if (!plane) throw new Error(`the engine returned no ${key} pass`);
      out.push({ name: `${stem}_light${i + 1}.exr`, bytes: encodeExrPlanes(width, height, rgb(plane, exposureGain(o.exposureEv))) });
    });
  }
  return out;
}

/** The names the files of a request will have, for an image (what `passFileNames` is for the application's own). */
export function passNamesOf(r: PassRequest, project: ProjectState, imageName: string): string[] {
  const stem = stemOf(imageName);
  const names = passFileNames(imageName, { keys: r.outputs, format: r.format });
  if (r.albedo) names.push(`${stem}_albedo.exr`);
  if (r.lightGroups) lightPassKeys(lightGroupsOf(project)).forEach((_, i) => names.push(`${stem}_light${i + 1}.exr`));
  return names;
}

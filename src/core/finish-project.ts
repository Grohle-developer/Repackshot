// The image adjustments of a whole project (phases E5b-2a, O3 and O6): the image state's glow, sharpen, colour and
// vignette, the active camera's veiling glare (O3) and its lens effects (O6: ghosts, the star, bloom, halation, dust and
// scratches). One place for every caller that draws or saves a picture, so they cannot disagree.

import { activeCamera } from './camera';
import { finishOf, type FinishSettings } from './image-finish';
import { ghostList, LENS_FX, lensEffectsActive, type LensFxPlan } from './lens-effects';
import { opticsOf, tracedOf } from './optics';
import type { ProjectState } from './store';
import { veilOfProject } from './veiling-glare';

/** The plan of a project's active camera's lens effects, or null when none is on (or none can show). */
export function lensFxOfProject(state: Pick<ProjectState, 'camera'>): LensFxPlan | null {
  const cam = activeCamera(state as ProjectState);
  const o = opticsOf(cam);
  const fx = o.effects;
  if (!fx || !lensEffectsActive(fx)) return null;
  const traced = tracedOf(o);
  const list = traced && fx.ghosts > 0 ? ghostList(traced).slice(0, LENS_FX.ghostCap) : [];
  const blades = o.blades >= 3 ? Math.round(o.blades) : 0;
  const ghosts = list.length > 0 ? { list: [...list], gain: fx.ghosts } : null;
  const star = fx.star > 0 && blades >= 3 ? { gain: fx.star, blades } : null;
  if (!ghosts && !star && !(fx.bloom > 0) && !(fx.halation > 0) && !(fx.dust > 0) && !(fx.scratches > 0)) return null;
  const plan: LensFxPlan = {
    key: '',
    ghosts,
    star,
    bloom: fx.bloom,
    halation: fx.halation,
    dust: fx.dust,
    scratches: fx.scratches,
    seed: fx.seed,
    iris: { blades, roundness: o.roundness, rotationDeg: o.rotationDeg },
    fNumber: cam.fstop,
    focalOverSensor: cam.focalMm / 36,
  };
  plan.key = [
    ghosts ? `${traced!.key}:${traced!.coating ?? ''}:${ghosts.gain}:${ghosts.list.map((g) => `${g.i}.${g.j}.${g.bands.map((b) => `${b.k}:${b.spread}`).join(":")}.${g.strength}`).join(',')}` : '',
    star ? star.gain : '',
    plan.bloom,
    plan.halation,
    plan.dust,
    plan.scratches,
    plan.seed,
    blades,
    plan.iris.roundness,
    plan.iris.rotationDeg,
    plan.fNumber,
    plan.focalOverSensor,
  ].join('|');
  return plan;
}

/** Every adjustment a picture of this project gets, or null when none does anything. */
export function finishOfProject(state: Pick<ProjectState, 'camera' | 'image'>): FinishSettings | null {
  return finishOf(state.image, veilOfProject(state), lensFxOfProject(state));
}

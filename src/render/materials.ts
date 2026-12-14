// Material instances to three.js MeshPhysicalMaterial, shared by the
// viewport and the thumbnail renderer. Approximations of the preview: wood is
// the mean colour of its pattern (the engine draws its rings, pores and grain,
// E6: rt_core::pattern), fabric the mean colour of its weave (the engine
// weaves it; M3d and M3e: the preview bakes a family's wood, and a fabric
// whose threads read, through their pattern node instead), fuzz is sheen, wear is not drawn; the engine draws glass
// (refraction, absorption, thin walls), the clear coat, opacity and anisotropy
// (E5). E9: a scattering medium is approximated as a translucent diffuse (the
// colour light comes back with, opaque when the medium is dense for the part's
// size, see-through when it is sparse), and (E9c) the dispersion of glass with
// three.js's own `dispersion`; the engine renders both in Full.

import * as THREE from 'three';
import { kelvinToRgb } from '../core/light-math';
import { schlickColourOf } from '../core/conductor';
import { coatingOf } from '../core/thin-film';
import { fabricMeanColor, wovenMeanColor, type MaterialInstance } from '../core/materials';
import { WOVEN_DEFAULTS } from '../data/weaves';
import { EMIT_RADIANCE_PER_WATT } from '../core/photometry';

/** Emissive radiance per watt of an emitter material: the one the path tracer uses too. */
export const EMIT_K = EMIT_RADIANCE_PER_WATT;

function rgbOf(v: unknown, fallback: readonly number[]): readonly number[] {
  return Array.isArray(v) && v.length >= 3 ? (v as number[]) : fallback;
}

function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function setLinear(c: THREE.Color, rgb: readonly number[]): void {
  c.setRGB(rgb[0], rgb[1], rgb[2], THREE.LinearSRGBColorSpace);
}

/**
 * The colour a dense, isotropic medium of single-scattering albedo `a` sends back: the similarity
 * relation of H. C. van de Hulst ("Multiple Light Scattering", 1980), `(1 - s)(1 - 0.139 s) / (1 +
 * 1.17 s)` with `s = √(1 - a)`. A preview estimate only (Fast mode); the engine walks the medium.
 */
export function diffuseOfMedium(a: number): number {
  const s = Math.sqrt(Math.max(0, 1 - Math.min(1, Math.max(0, a))));
  return ((1 - s) * (1 - 0.139 * s)) / (1 + 1.17 * s);
}

/**
 * How see-through a part of `partSizeMm` is with a medium of mean free path `mfpMm` (Fast mode): 0
 * when the medium is dense for the part (light diffuses well before crossing it), 1 when sparse.
 */
export function clarityOfMedium(mfpMm: number, partSizeMm: number): number {
  if (!(mfpMm > 0)) return 1;
  return Math.min(1, Math.max(0, mfpMm / Math.max(1e-3, partSizeMm * 0.25)));
}

/**
 * A fabric's fuzz as three.js's sheen: its amount, roughness and a colour a little lighter than the warp. M3e: also on
 * top of a fabric of the family that the Fast preview bakes through the Fabric node (render/preview.ts), whose bake
 * gives a Simple material without it.
 */
export function applyFuzz(m: THREE.MeshPhysicalMaterial, p: MaterialInstance['params']): void {
  const a = rgbOf(p.threadColor1, [0.7, 0.7, 0.68]);
  m.sheen = num(p.fuzz, 0.3);
  m.sheenRoughness = num(p.fuzzRoughness, 0.5);
  setLinear(m.sheenColor, [Math.min(1, a[0] * 1.4), Math.min(1, a[1] * 1.4), Math.min(1, a[2] * 1.4)]);
}

/**
 * M4: the colour Fast gives a metal: its reflectivity as it is without an edge tint, and with one the closest Schlick colour
 * (`schlickColourOf`). The base colour of a metal with an edge tint is its reflectivity, which the engine reads that way.
 */
export function fastMetalColour(p: MaterialInstance['params']): readonly number[] {
  const base = rgbOf(p.baseColor, [0.8, 0.8, 0.8]);
  if (!Array.isArray(p.edgeTint) || p.edgeTint.length < 3) return base;
  return schlickColourOf({ reflectivity: base, edgeTint: p.edgeTint as number[] });
}

/**
 * M7: a coating as three.js's own thin-film iridescence (its Fresnel is Belcour and Barla's, the model the engine's film is a
 * generalisation of): ONE layer, the outer one of the coating (the multicoat's MgF2, the dichroic's first layer), at its
 * thickness and index. An approximation: the engine's film has up to two layers, and its colours differ a little (three.js
 * integrates its own spectrum); what Fast shows is that the surface is coated and the hue it shifts through, not the exact
 * numbers. Full mode and renders draw the film itself.
 */
export function applyCoating(m: THREE.MeshPhysicalMaterial, p: MaterialInstance['params']): void {
  m.iridescence = 0;
  m.iridescenceIOR = 1.3;
  m.iridescenceThicknessRange = [100, 400];
  const film = coatingOf(p);
  if (!film) return;
  m.iridescence = 1;
  m.iridescenceIOR = Math.max(1, film[1]);
  m.iridescenceThicknessRange = [film[0], film[0]];
}

/** Writes an instance into a physical material (in place; three bumps versions when needed). */
export function applyMaterial(m: THREE.MeshPhysicalMaterial, inst: MaterialInstance, partSizeMm: number): void {
  const p = inst.params;
  // Reset to neutral so a family change leaves nothing behind.
  setLinear(m.color, [0.8, 0.8, 0.8]);
  m.metalness = 0;
  m.roughness = 0.5;
  m.clearcoat = 0;
  m.clearcoatRoughness = 0.03;
  m.ior = 1.5;
  m.transmission = 0;
  m.thickness = 0;
  m.anisotropy = 0;
  m.sheen = 0;
  m.opacity = 1;
  m.transparent = false;
  m.emissive.setRGB(0, 0, 0);
  m.emissiveIntensity = 1;
  m.specularIntensity = 1;
  m.attenuationDistance = Infinity;
  setLinear(m.attenuationColor, [1, 1, 1]);
  m.dispersion = 0;

  switch (inst.family) {
    case 'SIMPLE': {
      const base = rgbOf(p.baseColor, [0.8, 0.8, 0.8]);
      setLinear(m.color, base);
      m.metalness = num(p.metallic, 0);
      // M4: a metal with an edge tint. three.js shades a metal as Schlick from its colour up to white, with no edge tint to give:
      // the colour it gets is the Schlick F0 whose curve has the same hemispherical average as the metal's own (core/conductor.ts).
      if (m.metalness > 0) setLinear(m.color, fastMetalColour(p));
      m.roughness = num(p.roughness, 0.5);
      m.clearcoat = num(p.coat, 0);
      m.clearcoatRoughness = num(p.coatRoughness, 0.03);
      m.ior = num(p.ior, 1.5);
      m.transmission = num(p.transmission, 0);
      if (m.transmission > 0) m.thickness = partSizeMm * 0.02;
      m.anisotropy = num(p.anisotropic, 0);
      const opacity = num(p.opacity, 1) * (base[3] ?? 1);
      m.opacity = opacity;
      m.transparent = opacity < 1;
      break;
    }
    case 'GLASS': {
      // As the engine (io/rsb.ts materialToRsb): the colour is what light keeps after `absorptionMm` inside
      // (0: a surface tint); a thin wall does not refract.
      const base = rgbOf(p.baseColor, [1, 1, 1]);
      const absorption = Math.max(0, num(p.absorptionMm, 50));
      m.roughness = num(p.roughness, 0);
      m.ior = num(p.ior, 1.52);
      m.transmission = num(p.transmission, 1);
      m.thickness = p.walls === 'THIN' ? 0 : partSizeMm * 0.06;
      if (absorption > 0 && p.walls !== 'THIN') {
        setLinear(m.color, [1, 1, 1]);
        setLinear(m.attenuationColor, base);
        m.attenuationDistance = absorption;
      } else setLinear(m.color, base);
      // K2: a thin wall (a window pane) is not drawn through three.js's transmission pass. That pass samples a copy of
      // the opaque scene and darkens what it shows (a pane over a mid grey read a fifth darker than the grey itself), which
      // is the opposite of a pane the engine lets everything straight through. Fast draws it as a nearly clear sheet over
      // the scene, tinted by its colour, that keeps its reflections: what is behind it shows as it is.
      if (p.walls === 'THIN') {
        const tint = (base[0] + base[1] + base[2]) / 3;
        m.transmission = 0;
        m.thickness = 0;
        m.opacity = Math.min(1, 0.06 + 0.8 * (1 - tint) + (1 - num(p.transmission, 1)));
        m.transparent = true;
      }
      // E9, Fast's approximation of the scattering medium: what light comes back with as a diffuse
      // colour, weighted against the glass by how see-through the part is for its size.
      const mfp = Math.max(0, num(p.scatterMm, 0));
      if (mfp > 0 && p.walls !== 'THIN') {
        const albedo = rgbOf(p.scatterColor, [1, 1, 1]);
        const back = [0, 1, 2].map((i) => diffuseOfMedium(albedo[i]));
        const clarity = clarityOfMedium(mfp, partSizeMm);
        setLinear(m.color, back);
        m.transmission *= clarity;
        m.roughness = Math.max(m.roughness, 0.35 * (1 - clarity));
      }
      // E9c: dispersion as three.js defines it for glTF (KHR_materials_dispersion: 20 / Abbe number),
      // on solid glass without a medium, as the engine (rt_core::integrator::dispersion).
      const abbe = Math.max(0, num(p.abbe, 0));
      m.dispersion = abbe > 0 && p.walls !== 'THIN' && !(mfp > 0) ? Math.min(2, 20 / abbe) : 0;
      break;
    }
    case 'WOOD': {
      const a = rgbOf(p.woodColor1, [0.56, 0.38, 0.21]);
      const b = rgbOf(p.woodColor2, [0.3, 0.18, 0.09]);
      setLinear(m.color, [a[0] * 0.6 + b[0] * 0.4, a[1] * 0.6 + b[1] * 0.4, a[2] * 0.6 + b[2] * 0.4]);
      m.roughness = num(p.roughness, 0.45);
      m.clearcoat = num(p.coat, 0);
      break;
    }
    case 'FABRIC': {
      setLinear(m.color, fabricMeanColor(p));
      m.roughness = num(p.roughness, 0.75);
      applyFuzz(m, p);
      m.clearcoat = num(p.coat, 0);
      m.clearcoatRoughness = num(p.coatRoughness, 0.05);
      break;
    }
    case 'WOVEN': {
      // M5a: the mean colour of its weave, its fibres' roughness and, as three.js's sheen, the fibres' glow at grazing angles in the
      // thread's colour; the engine weaves the threads (Full mode and renders).
      const a = rgbOf(p.threadColor1, [0.7, 0.7, 0.68]);
      setLinear(m.color, wovenMeanColor(p));
      m.roughness = num(p.fibreRoughness, WOVEN_DEFAULTS.fibreRoughness);
      m.sheen = num(p.sheen, WOVEN_DEFAULTS.sheen);
      m.sheenRoughness = 0.5;
      setLinear(m.sheenColor, [0.3 + 0.7 * a[0], 0.3 + 0.7 * a[1], 0.3 + 0.7 * a[2]]);
      break;
    }
    case 'EMISSIVE': {
      setLinear(m.color, [0.03, 0.03, 0.03]);
      m.roughness = 0.4;
      const c = p.emitKind === 'COLOR' ? rgbOf(p.emitColor, [1, 1, 1]) : kelvinToRgb(num(p.temperature, 5600));
      setLinear(m.emissive, c);
      m.emissiveIntensity = num(p.emitPower, 50) * EMIT_K;
      break;
    }
  }
  // M7: only the standard and the glass families have a coating (the others reset what a coating left).
  applyCoating(m, inst.family === 'SIMPLE' || inst.family === 'GLASS' ? p : {});
  m.needsUpdate = true;
}

export function makeMaterial(inst: MaterialInstance | null, partSizeMm: number): THREE.MeshPhysicalMaterial {
  const m = new THREE.MeshPhysicalMaterial({ side: THREE.FrontSide });
  if (inst) applyMaterial(m, inst, partSizeMm);
  return m;
}

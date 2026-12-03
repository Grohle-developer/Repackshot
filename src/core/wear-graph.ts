// Visible wear (phase E7, SPEC §3.3): the wear of a material as nodes over what the material already is.
//
// The eight wear types of data/wear.ts are not a second shading model: they are a graph of the node catalogue
// (data/material-nodes.ts) laid over the material's own graph (its nodes in Nodes mode, or the minimal graph of its
// parameters, core/material-graph.ts `minimalGraph`), and the result goes where every node material goes: compiled
// to a program (core/material-program.ts) that the engine runs point by point (M3b) and the Fast preview bakes
// (M3a). Nothing is stored: the graph is made from `material.wear` when the scene is written, and a material whose
// wear does nothing has none, so its image is the one it had (the master at 0 changes no byte of the scene).
//
// The layers, in the order they lie on a real part (each a mask in 0…1 that moves the outputs it touches):
//
//   roughVar   fine centred noise added to the roughness.
//   patina     a large blotch with a broken edge; the more of it, the more surface. Colour, roughness, metal, coat.
//   edges      the substrate shows on convex edges (the engine's curvature, `Curvature ▸ Edges and fillets`), broken by
//              noise.
//              Colour, roughness, metal, coat.
//   scratches  contour lines of three noises stretched in three directions, where a large noise lets them be.
//              Colour (the groove), roughness, relief.
//   dents      low-frequency relief.
//   dirt       collects in cavities and next to other parts (`Curvature ▸ Cavities and contact`), broken by noise; it
//              multiplies the colour.
//              Colour, roughness, metal, coat.
//   smudges    large soft blotches with fine texture inside: they pull the gloss towards a greasy sheen.
//              Roughness, coat roughness.
//   dust       settles on what faces up (`Geometry ▸ Facing up (scene)`), broken by noise; dielectric.
//              Colour, roughness, metal, coat.
//
// A wear drawn before E7b (`WearProps.around` absent) keeps its three sources of then: `Edges`, `Cavities` and the part's
// own `Facing up`.
//
// Each type's intensity is its own amount times the master. Sizes are in part sizes: `refSize` (metres) is the part
// the numbers were written for, so the same scratch is as fine on a ring as on a sofa; `scale` grows everything.
// The seed moves every noise, and a part's own variant (`perObject`) moves them again, so two parts with the same
// material do not repeat the pattern. Pure: no DOM, no engine.

import { WEAR_FAMILY_TYPES, WEAR_PROP_DEFAULTS } from '../data/wear';
import type { WearProps, WearType } from '../data/types';
import { cloneGraph, GRAPH_VERSION, minimalGraph, newNode, outputNode, type GraphLink, type GraphNode, type InputValue, type MaterialGraph, type ParamValue, type Vec3 } from './material-graph';
import type { MaterialInstance } from './materials';
import type { ProjectState } from './store';

/** The numbers of the look (rule 11: for the lead's verdict on the wear sheet). Frequencies are features per part size. */
export const WEAR_LOOK = {
  roughFreq: 45,
  roughGain: 0.6,
  patinaFreq: 2.2,
  patinaFineFreq: 30,
  patinaFine: 0.18,
  patinaFrom: 0.86,
  patinaSpan: 0.36,
  patinaEdge: 0.035,
  patinaRough: 0.8,
  /** How opaque a patina is on a material that is not a metal (a stain, a yellowing: the material shows through). */
  patinaOnDielectric: 0.55,
  edgeFreq: 28,
  edgeFrom: 1.02,
  edgeSpan: 0.95,
  edgeSoft: 0.1,
  /** The least curvature that wears or holds dirt: a flat face, and the facets of a round one, take none. */
  curvatureFloor: 0.06,
  scratchFreq: 2,
  scratchStretch: 16,
  scratchWidth: 0.003,
  scratchClusterFreq: 3,
  scratchFrom: 0.66,
  scratchSpan: 0.34,
  scratchRough: 0.35,
  scratchTint: 0.5,
  /** The depth of a scratch's groove at `scratchDepth` 0.5, in mm. */
  scratchDepthMm: 0.03,
  dentFreq: 5,
  /** The height of the dents at 1, as a fraction of the part size. */
  dentDepth: 0.012,
  dirtFreq: 18,
  dirtFrom: 1.02,
  dirtSpan: 0.95,
  dirtSoft: 0.12,
  dirtRough: 0.9,
  smudgeFreq: 3.5,
  smudgeFineFreq: 90,
  smudgeFrom: 0.72,
  smudgeSpan: 0.24,
  smudgeRough: 0.38,
  smudgeCoatRough: 0.35,
  dustFreq: 35,
  dustFrom: 1.0,
  dustSpan: 0.55,
  dustSoft: 0.12,
  dustOpacity: 0.9,
  dustRough: 0.92,
  colorFreq: 6,
  /** The variants a material's parts are spread over (`perObject`). */
  variants: 16,
} as const;

/** The order the layers are laid in. */
export const WEAR_ORDER: readonly WearType[] = ['roughVar', 'patina', 'edges', 'scratches', 'dents', 'dirt', 'smudges', 'dust'];

const clamp01 = (v: number) => (v > 1 ? 1 : v > 0 ? v : 0);
const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const rgb = (v: unknown, d: readonly number[]): Vec3 => (Array.isArray(v) && v.length >= 3 && v.slice(0, 3).every((x) => typeof x === 'number' && Number.isFinite(x)) ? [v[0], v[1], v[2]] : [d[0], d[1], d[2]]);

/** A material's wear with every field there (a project of before a field existed has not got it). */
export function wearOf(m: Pick<MaterialInstance, 'wear'>): WearProps {
  return { ...WEAR_PROP_DEFAULTS, ...(m.wear ?? {}) };
}

/** What each type of wear amounts to on a material: its own amount times the master, 0 for a type its family has not. */
export function wearAmounts(m: Pick<MaterialInstance, 'family' | 'wear'>): Record<WearType, number> {
  const w = wearOf(m);
  const types = WEAR_FAMILY_TYPES[m.family] ?? new Set<WearType>();
  const master = clamp01(num(w.amount, 0));
  const out = {} as Record<WearType, number>;
  for (const t of WEAR_ORDER) out[t] = types.has(t) ? clamp01(master * clamp01(num(w[t], 0))) : 0;
  return out;
}

/** Whether a material's wear draws anything. */
export function wearActive(m: Pick<MaterialInstance, 'family' | 'wear'>): boolean {
  const a = wearAmounts(m);
  return WEAR_ORDER.some((t) => a[t] > 0);
}

/**
 * The variant of a part's wear: 0 when the material does not vary per part, else one of `WEAR_LOOK.variants` from
 * the part's id (the same part, the same wear, in every render).
 */
export function wearVariant(m: Pick<MaterialInstance, 'wear'>, partId: string): number {
  if (!wearOf(m).perObject) return 0;
  let h = 2166136261;
  for (let i = 0; i < partId.length; i++) {
    h ^= partId.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % WEAR_LOOK.variants;
}

/**
 * E7b: the variants the parts that wear a material fall in, smallest first: what the Fast preview bakes one copy each
 * for (render/preview.ts). Empty for a material whose wear draws nothing.
 */
export function wornVariants(s: Pick<ProjectState, 'scene'>, m: MaterialInstance): number[] {
  if (!wearActive(m)) return [];
  const out = new Set<number>();
  for (const n of Object.values(s.scene.nodes)) {
    if (n.mesh && (n.material === m.id || n.faceMaterials?.some((f) => f.material === m.id))) out.add(wearVariant(m, n.id));
  }
  return [...out].sort((a, b) => a - b);
}

// --- Building ---------------------------------------------------------------------------------------

/** A value in the graph: a constant, or an output socket of a node. */
interface Ref {
  node: string;
  output: string;
}
type Sig = number | Ref;
type Col = Vec3 | Ref;
const isRef = (v: unknown): v is Ref => typeof v === 'object' && v !== null && !Array.isArray(v);

class Builder {
  readonly nodes: GraphNode[];
  readonly links: GraphLink[];
  private next: number;
  private row = 0;

  constructor(base: MaterialGraph) {
    const g = cloneGraph(base);
    this.nodes = g.nodes;
    this.links = g.links;
    this.next = 1 + Math.max(0, ...g.nodes.map((n) => Number(/^n(\d+)$/.exec(n.id)?.[1] ?? 0)));
  }

  /** A node of the catalogue with its parameters and inputs (a constant inline, a reference linked). */
  add(type: string, params: Record<string, ParamValue> = {}, inputs: Record<string, Sig | Col | undefined> = {}): string {
    const id = `n${this.next++}`;
    // Laid out left of the material's own nodes, should the graph ever be looked at.
    const node = newNode(type, id, -260 - 220 * (this.row % 6), 60 + 90 * Math.floor(this.row / 6))!;
    this.row++;
    Object.assign(node.params, params);
    this.nodes.push(node);
    for (const [key, v] of Object.entries(inputs)) {
      if (v === undefined) continue;
      if (isRef(v)) this.links.push({ from: v.node, output: v.output, to: id, input: key });
      else node.inputs[key] = v as InputValue;
    }
    return id;
  }

  math(op: string, a: Sig, b?: Sig, c?: Sig, clamp = false): Ref {
    return { node: this.add('MATH', { op, clamp }, { a, b, c }), output: 'value' };
  }

  /** smoothstep(lo, hi, x): 0 at `lo`, 1 at `hi` (the edges may be the other way round). */
  smooth(x: Sig, lo: number, hi: number): Ref {
    return this.math('SMOOTHSTEP', x, lo, hi);
  }

  /** a + (b − a) · t. */
  lerp(a: Sig, b: number, t: Sig): Sig {
    if (!isRef(a)) return this.math('MULTIPLY_ADD', t, b - a, a);
    return this.math('MULTIPLY_ADD', this.math('SUBTRACT', b, a), t, a);
  }

  mix(fac: Sig, a: Col, b: Col, blend = 'MIX'): Ref {
    return { node: this.add('MIX', { blend, clamp: false }, { fac, a, b }), output: 'color' };
  }

  noise(scale: number, seed: number, octaves: number, vector?: Ref, gain = 0.5): Ref {
    return { node: this.add('NOISE', { kind: 'PERLIN', octaves, lacunarity: 2, gain, seed: ((seed % 65536) + 65536) % 65536 }, { scale, vector }), output: 'value' };
  }

  /** What the output node's input `key` receives now. */
  source(out: GraphNode, key: string, fallback: Sig | Col): Sig | Col {
    const link = this.links.find((l) => l.to === out.id && l.input === key);
    if (link) return { node: link.from, output: link.output };
    const v = out.inputs[key];
    return v === undefined ? fallback : (v as Sig | Col);
  }

  /** Makes the output node's input `key` receive `v`. */
  drive(out: GraphNode, key: string, v: Sig | Col): void {
    for (let i = this.links.length - 1; i >= 0; i--) if (this.links[i].to === out.id && this.links[i].input === key) this.links.splice(i, 1);
    if (isRef(v)) this.links.push({ from: v.node, output: v.output, to: out.id, input: key });
    else out.inputs[key] = v as InputValue;
  }
}

/**
 * The graph of a material with its wear laid over it, or null when its wear draws nothing. `variant` is the part's
 * (`wearVariant`): it moves every noise.
 */
export function buildWearGraph(m: MaterialInstance, variant = 0): MaterialGraph | null {
  const amount = wearAmounts(m);
  if (!WEAR_ORDER.some((t) => amount[t] > 0)) return null;
  const w = wearOf(m);
  const K = WEAR_LOOK;
  const b = new Builder(m.graph ?? minimalGraph(m));
  const out = outputNode({ version: GRAPH_VERSION, nodes: b.nodes, links: b.links });
  if (!out) return null;

  // Sizes. The noise reads the part's coordinates in tenths of a metre: `per` is one feature across the part size.
  const refMm = Math.max(1, num(w.refSize, 0.2) * 1000);
  const grow = Math.max(0.01, num(w.scale, 1));
  const per = 100 / (refMm * grow);
  const seed0 = Math.round(num(w.seed, 0)) * 31 + variant * 131;
  const seed = (layer: number) => seed0 + layer * 7;
  const metal = num(m.params.metallic, 0) > 0.5;
  const glass = m.family === 'GLASS';
  // E7b: the fillets, the other parts and the scene's vertical, for a wear that goes by them.
  const around = w.around === true;

  // What the material is, output by output, as the layers leave it.
  let color = b.source(out, 'baseColor', [0.8, 0.8, 0.8]) as Col;
  let rough = b.source(out, 'roughness', 0.5) as Sig;
  let metallic = b.source(out, 'metallic', 0) as Sig;
  let coat = b.source(out, 'coat', 0) as Sig;
  let coatRough = b.source(out, 'coatRoughness', 0.03) as Sig;
  let transmission = b.source(out, 'transmission', 0) as Sig;
  const bumpLink = b.links.find((l) => l.to === out.id && l.input === 'bump');
  let height: Sig = bumpLink ? { node: bumpLink.from, output: bumpLink.output } : 0;
  const touched = new Set<string>();
  const hasCoat = isRef(coat) || coat > 0;
  const hasMetal = isRef(metallic) || metallic > 0;

  // The wear's own colours vary a little over the part (`colorVar`).
  const cv = clamp01(num(w.colorVar, 0));
  const tint = cv > 0 ? b.math('MULTIPLY_ADD', b.noise((K.colorFreq * per) / Math.max(0.01, num(w.colorScale, 1)), seed(15), 2), 2 * cv, 1 - cv) : null;
  const varied = (c: Vec3): Col => (tint ? b.mix(1, c, tint, 'MULTIPLY') : c);

  /** A layer that covers: the outputs go towards the layer's own values by its mask. */
  const cover = (mask: Sig, to: { color?: Col; colorBlend?: string; colorBy?: number; rough?: number; roughBy?: number; metal?: number; metalBy?: number; coat?: number; coatRough?: number; coatRoughBy?: number; transmission?: number }): void => {
    const by = (k: number | undefined): Sig => (k === undefined || k === 1 ? mask : b.math('MULTIPLY', mask, k));
    if (to.color !== undefined) {
      color = b.mix(by(to.colorBy), color, to.color, to.colorBlend ?? 'MIX');
      touched.add('baseColor');
    }
    if (to.rough !== undefined) {
      rough = b.lerp(rough, to.rough, by(to.roughBy));
      touched.add('roughness');
    }
    if (to.metal !== undefined && (hasMetal || to.metal > 0)) {
      metallic = b.lerp(metallic, to.metal, by(to.metalBy));
      touched.add('metallic');
    }
    if (to.coat !== undefined && hasCoat) {
      coat = b.lerp(coat, to.coat, mask);
      touched.add('coat');
    }
    if (to.coatRough !== undefined && hasCoat) {
      coatRough = b.lerp(coatRough, to.coatRough, by(to.coatRoughBy));
      touched.add('coatRoughness');
    }
    // On glass a layer that covers stops the light going through.
    if (to.transmission !== undefined && glass) {
      transmission = b.lerp(transmission, 0, by(to.transmission));
      touched.add('transmission');
    }
  };

  for (const type of WEAR_ORDER) {
    const a = amount[type];
    if (!(a > 0)) continue;
    switch (type) {
      case 'roughVar': {
        const n = b.noise((K.roughFreq * per) / Math.max(0.01, num(w.roughScale, 1)), seed(1), 3);
        const g = K.roughGain * a;
        rough = b.math('MULTIPLY_ADD', n, g, isRef(rough) ? b.math('SUBTRACT', rough, 0.5 * g) : rough - 0.5 * g);
        touched.add('roughness');
        break;
      }
      case 'patina': {
        const f0 = (K.patinaFreq * per) / Math.max(0.01, num(w.patinaScale, 1));
        const big = b.noise(f0, seed(2), 4, undefined, 0.55);
        const fine = b.noise((K.patinaFineFreq * per) / Math.max(0.01, num(w.patinaScale, 1)), seed(3), 2);
        const x = b.math('MULTIPLY_ADD', fine, K.patinaFine, big);
        const th = K.patinaFrom - K.patinaSpan * a;
        const mask = b.smooth(x, th - K.patinaEdge, th + K.patinaEdge);
        cover(mask, { color: varied(rgb(w.patinaColor, [0.3, 0.14, 0.07])), colorBy: metal ? 1 : K.patinaOnDielectric, rough: K.patinaRough, roughBy: metal ? 1 : K.patinaOnDielectric, metal: 0, coat: 0, transmission: 0.6 });
        break;
      }
      case 'edges': {
        const edge: Ref = { node: b.add('CURVATURE', { radiusMm: Math.min(100, Math.max(0.05, num(w.edgeWidth, 0.008) * refMm * grow)) }), output: around ? 'rounded' : 'edges' };
        const n = b.noise(K.edgeFreq * per, seed(4), 3);
        const x = b.math('MULTIPLY', edge, b.math('MULTIPLY_ADD', n, 0.9, 0.55));
        const th = K.edgeFrom - K.edgeSpan * clamp01(a * (0.5 + clamp01(num(w.accumOutside, 0.5))));
        const lo = Math.max(K.curvatureFloor, th - K.edgeSoft);
        const mask = b.smooth(x, lo, lo + 2 * K.edgeSoft);
        cover(mask, { color: rgb(w.edgeColor, [0.75, 0.75, 0.75]), rough: clamp01(num(w.edgeRough, 0.3)), metal: clamp01(num(w.edgeMetal, 0)), coat: 0 });
        break;
      }
      case 'scratches': {
        const size = (refMm * grow * Math.max(0.01, num(w.scratchScale, 1))) / K.scratchFreq;
        const dirs: readonly (readonly [axis: string, deg: number])[] = [
          ['Z', 25],
          ['X', 80],
          ['Y', -35],
        ];
        let lines: Sig = 0;
        dirs.forEach(([axis, deg], i) => {
          const at: Ref = { node: b.add('MAPPING', { projection: 'OBJECT', axis, sizeMm: size, rotationDeg: deg, repeatU: 1, repeatV: K.scratchStretch, offsetU: ((seed0 * 0.37 + i * 1.7) % 50) + 0, offsetV: (seed0 * 0.11 + i * 2.3) % 50 }), output: 'vector' };
          // One octave: a scratch is a stroke, not a coastline.
          const n = b.noise(1, seed(5 + i), 1, at);
          // A line where the noise crosses its middle: 1 on the contour, 0 a hair away from it.
          const line = b.smooth(b.math('ABSOLUTE', b.math('SUBTRACT', n, 0.5)), K.scratchWidth, 0);
          lines = i === 0 ? line : b.math('MAXIMUM', lines, line);
        });
        const cluster = b.noise(K.scratchClusterFreq * per, seed(8), 2);
        const th = K.scratchFrom - K.scratchSpan * a;
        // Where the large noise lets them be, and fainter the fewer there are.
        const mask = b.math('MULTIPLY', lines, b.math('MULTIPLY', b.smooth(cluster, th - 0.08, th + 0.08), Math.min(1, 0.3 + a)));
        color = b.mix(b.math('MULTIPLY', mask, K.scratchTint), color, rgb(w.scratchColor, [0.8, 0.8, 0.8]));
        touched.add('baseColor');
        rough = b.math('MULTIPLY_ADD', mask, K.scratchRough, rough);
        touched.add('roughness');
        const depth = K.scratchDepthMm * 2 * Math.max(0, num(w.scratchDepth, 0.5)) * Math.max(0, num(w.relief, 1));
        if (depth > 0) {
          height = b.math('MULTIPLY_ADD', mask, -depth, height);
          touched.add('bump');
        }
        break;
      }
      case 'dents': {
        const g = a * Math.max(0, num(w.relief, 1)) * K.dentDepth * refMm * grow;
        if (!(g > 0)) break;
        const n = b.noise((K.dentFreq * per) / Math.max(0.01, num(w.dentScale, 1)), seed(9), 2);
        height = b.math('MULTIPLY_ADD', n, g, isRef(height) ? b.math('SUBTRACT', height, 0.5 * g) : height - 0.5 * g);
        touched.add('bump');
        break;
      }
      case 'dirt': {
        const cavity: Ref = { node: b.add('CURVATURE', { radiusMm: Math.min(100, Math.max(0.05, num(w.dirtDistance, 0.06) * refMm * grow)) }), output: around ? 'near' : 'cavities' };
        const n = b.noise(K.dirtFreq * per, seed(10), 3);
        const x = b.math('MULTIPLY', cavity, b.math('MULTIPLY_ADD', n, 0.9, 0.55));
        const th = K.dirtFrom - K.dirtSpan * clamp01(a * (0.5 + clamp01(num(w.accumInside, 0.5))));
        const lo = Math.max(K.curvatureFloor, th - K.dirtSoft);
        const mask = b.smooth(x, lo, lo + 2 * K.dirtSoft);
        cover(mask, { color: varied(rgb(w.dirtColor, [0.28, 0.23, 0.18])), colorBlend: 'MULTIPLY', rough: K.dirtRough, roughBy: 0.85, metal: 0, metalBy: 0.6, coat: 0, transmission: 0.6 });
        break;
      }
      case 'smudges': {
        const s = Math.max(0.01, num(w.smudgeScale, 1));
        const blot = b.noise((K.smudgeFreq * per) / s, seed(11), 2);
        const fine = b.noise((K.smudgeFineFreq * per) / s, seed(12), 2);
        const th = K.smudgeFrom - K.smudgeSpan * a;
        // The blotch times its own fine texture (about 1 on average), times how much of it there is.
        const mask = b.math('MULTIPLY', b.smooth(blot, th - 0.1, th + 0.1), b.math('MULTIPLY_ADD', fine, a, 0.5 * a), undefined, true);
        cover(mask, { rough: K.smudgeRough, roughBy: 0.7, coatRough: K.smudgeCoatRough, coatRoughBy: 0.8 });
        break;
      }
      case 'dust': {
        const up: Ref = { node: b.add('GEOMETRY'), output: around ? 'upScene' : 'up' };
        const fine = b.noise(K.dustFreq * per, seed(13), 3);
        const big = b.noise((K.dustFreq * per) / 8, seed(14), 2);
        const x = b.math('MULTIPLY_ADD', fine, 0.5, big);
        const th = K.dustFrom - K.dustSpan * a;
        const lying = b.math('MULTIPLY', b.smooth(up, 0.15, 0.85), b.smooth(x, th - K.dustSoft, th + K.dustSoft));
        const mask = b.math('MULTIPLY', lying, Math.min(1, 0.35 + a));
        cover(mask, { color: varied(rgb(w.dustColor, [0.55, 0.52, 0.48])), colorBy: K.dustOpacity, rough: K.dustRough, metal: 0, coat: 0, transmission: 0.7 });
        break;
      }
    }
  }

  if (touched.has('baseColor')) b.drive(out, 'baseColor', color);
  // A roughness the layers moved stays a roughness.
  if (touched.has('roughness')) b.drive(out, 'roughness', isRef(rough) ? b.math('MINIMUM', rough, 1, undefined, true) : clamp01(rough));
  if (touched.has('metallic')) b.drive(out, 'metallic', metallic);
  if (touched.has('coat')) b.drive(out, 'coat', coat);
  if (touched.has('coatRoughness')) b.drive(out, 'coatRoughness', coatRough);
  if (touched.has('transmission')) b.drive(out, 'transmission', transmission);
  if (touched.has('bump') && isRef(height)) b.drive(out, 'bump', height);
  return { version: GRAPH_VERSION, nodes: b.nodes, links: b.links };
}

const cache = new WeakMap<MaterialInstance, Map<number, MaterialGraph | null>>();

/**
 * `buildWearGraph`, made once per material instance and variant (the store replaces an instance when it changes), so
 * the program and the bake of a worn material are made once too.
 */
export function wearGraph(m: MaterialInstance, variant = 0): MaterialGraph | null {
  let byVariant = cache.get(m);
  if (!byVariant) cache.set(m, (byVariant = new Map()));
  if (!byVariant.has(variant)) byVariant.set(variant, buildWearGraph(m, variant));
  return byVariant.get(variant) ?? null;
}

/** The graph a material draws through: its wear's when it has any, else its own (Nodes mode), else none. */
export function drawnGraph(m: MaterialInstance, variant = 0): MaterialGraph | null {
  return wearGraph(m, variant) ?? m.graph ?? null;
}
